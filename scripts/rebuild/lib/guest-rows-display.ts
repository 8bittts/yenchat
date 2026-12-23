// The notarized image on a display that is not Retina (`_docs/16-rebuild.md` →
// Keychain, repair scripts and a 1x display in the guest, EPV-dmg-layout). The
// guest's display is Retina, so a tool gives it the 1x mode of the same size, and
// the guest's own backing scale says whether that worked. The image opens the
// way a double-click opens it, twice, and the window server gives the size of
// Finder's window. Nothing asks Finder a question, because macOS would then
// ask a person for a permission. The picture is for that person's eyes.

import { copyFileSync } from "node:fs";
import { join } from "node:path";
import type { Fact, GuestStep, Steps } from "./guest-rows";
import { RUN_DIR } from "./guest-run";
import { compileForGuest, GUEST_ONLY } from "./guest-swift";

const DIR = `${RUN_DIR}/rows`;
const IMAGE = `${DIR}/YEN.dmg`;
/** The window that _docs/05-infrastructure.md and script 14 give the image. */
export const WINDOW = "600x660";

const MODE_MAIN = "scripts/rebuild/lib/display-mode.swift";
export const MODE_SOURCES = [MODE_MAIN, GUEST_ONLY];

/** Compile the tool that gives the guest's display its 1x mode. */
export function compileMode(root: string, work: string): string {
	const out = join(work, "displaymode");
	const main = join(work, "main.swift");
	copyFileSync(join(root, MODE_MAIN), main);
	compileForGuest(out, [main, join(root, GUEST_ONLY)]);
	return out;
}

const SCREEN_JS = `ObjC.import('AppKit');
function run() {
  const screens = $.NSScreen.screens;
  const out = [];
  for (let i = 0; i < screens.count; i++) {
    const s = screens.objectAtIndex(i);
    out.push('scale=' + s.backingScaleFactor, 'points=' + s.frame.size.width + 'x' + s.frame.size.height);
  }
  out.push('screens=' + screens.count);
  return out.join('\\n');
}`;

/** Setup Assistant covers the desktop of the baseline. To end it ends the login session too, so the clone restarts without it. */
const NO_ASSISTANT = `set -e
defaults write com.apple.loginwindow LoginwindowLaunchesRelaunchApps -bool false
defaults write com.apple.loginwindow MiniBuddyLaunch -bool false
echo "marker=rr-no-assistant"
`;

const desktop = (toolSha: string) => `set -e
mkdir -p "${DIR}"
test "$(shasum -a 256 "${RUN_DIR}/displaymode" | cut -d' ' -f1)" = "${toolSha}"
cp "${RUN_DIR}/displaymode" "${DIR}/displaymode"
chmod 755 "${DIR}/displaymode"
"${DIR}/displaymode"
sleep 15
if pgrep -x "Setup Assistant" > /dev/null; then echo "desktop=covered"; else echo "desktop=clear"; fi
cat > "${DIR}/screen.js" <<'YEN_JS'
${SCREEN_JS}
YEN_JS
osascript -l JavaScript "${DIR}/screen.js"
echo "marker=rr-desktop"
`;

const SIZES = `finder_windows() {
  osascript -l JavaScript "${RUN_DIR}/windows.js" | sed -nE 's/.*"owner":"Finder".*"layer":0,.*"width":([0-9]+),"height":([0-9]+).*/\\1x\\2/p' | paste -sd, -
}`;

const openStep = (time: string, picture: string): GuestStep => ({
	name: `rr-open-${time}`,
	script: `set -e
${SIZES}
echo "windows_before=$(finder_windows)"
open "${IMAGE}"
i=0
while [ -z "$(finder_windows)" ] && [ $i -lt 60 ]; do sleep 1; i=$((i+1)); done
sleep 5
echo "windows=$(finder_windows)"
echo "marker=rr-open-${time}"
`,
	seconds: 200,
	picture,
});

const EJECT = `set -e
${SIZES}
volume=$(hdiutil info | awk -F'\\t' -v image="${IMAGE}" '/^image-path/ { on = index($0, image) > 0 } on && $3 ~ /^\\/Volumes\\// { print $3; exit }')
test -n "$volume"
hdiutil detach "$volume" > /dev/null
i=0
while [ -n "$(finder_windows)" ] && [ $i -lt 30 ]; do sleep 1; i=$((i+1)); done
echo "windows=$(finder_windows)"
echo "marker=rr-eject"
`;

export function displaySteps(imageSha: string, toolSha: string): GuestStep[] {
	if (![imageSha, toolSha].every((sha) => /^[0-9a-f]{64}$/.test(sha)))
		throw new Error("bad digest");
	return [
		{
			name: "rr-no-assistant",
			script: NO_ASSISTANT,
			seconds: 60,
			restart: true,
		},
		{ name: "rr-desktop", script: desktop(toolSha), seconds: 60 },
		{
			name: "rr-image",
			script: `set -e
test "$(shasum -a 256 "${RUN_DIR}/app.dmg" | cut -d' ' -f1)" = "${imageSha}"
cp "${RUN_DIR}/app.dmg" "${IMAGE}"
echo "gatekeeper=$(spctl -a -t open --context context:primary-signature "${IMAGE}" > /dev/null 2>&1 && echo accepted || echo rejected)"
echo "marker=rr-image"
`,
			seconds: 120,
		},
		openStep("first", "first.png"),
		{ name: "rr-eject", script: EJECT, seconds: 60 },
		openStep("again", "again.png"),
	];
}

export function judgeDisplay(
	steps: Steps,
	pictures: Record<string, string>,
): Fact[] {
	const desktop = steps["rr-desktop"] ?? {};
	const first = steps["rr-open-first"] ?? {};
	const again = steps["rr-open-again"] ?? {};
	const kept = Object.values(pictures);
	const gatekeeper = steps["rr-image"]?.gatekeeper ?? "unread";
	return [
		{
			fact: "gatekeeper-accepts-the-image",
			holds: gatekeeper === "accepted",
			observed: gatekeeper,
		},
		{
			fact: "display-is-1x",
			holds: desktop.screens === "1" && desktop.scale === "1",
			observed: `${desktop.screens ?? "no"} display, scale ${desktop.scale ?? "unread"}, ${desktop.points ?? "?"} points`,
		},
		{
			fact: "image-opens-one-window",
			holds: first.windows_before === "" && first.windows === WINDOW,
			observed: `Finder windows ${first.windows_before || "none"}, then ${first.windows || "none"}`,
		},
		{
			fact: "second-opening-is-the-same",
			holds: steps["rr-eject"]?.windows === "" && again.windows === WINDOW,
			observed: `Finder windows ${again.windows || "none"}`,
		},
		{
			fact: "pictures-kept",
			holds:
				desktop.desktop === "clear" &&
				kept.length === 2 &&
				kept.every((sha) => /^[0-9a-f]{64}$/.test(sha)),
			observed: `${kept.length} pictures, desktop ${desktop.desktop ?? "unread"}`,
		},
	];
}
