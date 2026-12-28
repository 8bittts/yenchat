// The guest-side steps the guest runs share. Each function returns
// a script that runs inside the guest through `limactl shell ... /bin/sh -s`
// and prints `key=value` step markers; the harness requires each marker.
// Everything a step writes stays in RUN_DIR inside the disposable clone.

import { SNAPSHOT_PL, WINDOWS_JS } from "./guest-collect";

export const RUN_DIR = "/Users/Shared/yen-run";
export const APP_PATH = "/Applications/YEN.app";
/** The CLI the installed app bundles. */
export const BUNDLED_CLI = `${APP_PATH}/Contents/Resources/bin/yen`;

/** The name of a pushed verify copy (`lib/guest-copy-run.ts`). */
export const VERIFY_COPY = "YENVerify.app";

/** Refuse a value that could leave its place in a script; `what` names it, and the value is not shown. */
export function need(ok: boolean, what: string): void {
	if (!ok) throw new Error(`unsafe ${what}`);
}

/** Shell that defines `reports <folder> [name]`: the count of its files. It fails on a folder it cannot read, so assign the count under `set -e`. */
export const REPORTS = `reports() {
  [ -e "$1" ] || { echo 0; return; }
  found=$(find "$1" -type f -iname "\${2:-*}") || return 1
  printf '%s' "$found" | awk 'END { print NR }'
}
OWN_REPORTS="$HOME/.local/state/yen/crash"; SYSTEM_REPORTS="$HOME/Library/Logs/DiagnosticReports"`;

export interface GuestStep {
	name: string;
	script: string;
	seconds: number;
}

/** Shell that writes a file from its text; `tag` must be no line of the text. */
export function heredoc(path: string, text: string, tag: string): string {
	need(!text.split("\n").includes(tag), "file text");
	return `cat > "${path}" <<'${tag}'\n${text.replace(/\n$/, "")}\n${tag}\n`;
}

/** Shell that fails on a home with shell files and says whether it holds YEN preferences. */
export const CLEAN_HOME = `test ! -e "$HOME/.zshrc"; test ! -e "$HOME/.zshenv"
if ls "$HOME/Library/Preferences" | grep -q '^com\\.yenchat\\.'; then echo "yen_before=present"; else echo "yen_before=absent"; fi`;

/** The `<prefix>-app` step: unpack the pushed verify copy into `dir`/apps, check its signature and name its build. */
export function copyAppStep(
	prefix: string,
	dir: string,
	sha: string,
): GuestStep {
	need(/^[0-9a-f]{64}$/.test(sha), "digest");
	const app = `${dir}/apps/${VERIFY_COPY}`;
	const script = `set -e
cd "${RUN_DIR}"
test "$(shasum -a 256 app.tgz | cut -d' ' -f1)" = "${sha}"
tar -xzf app.tgz -C "${dir}/apps"
codesign --verify --deep --strict "${app}"
echo "verify_id=$(defaults read "${app}/Contents/Info" CFBundleIdentifier)"
echo "verify_commit=$(defaults read "${app}/Contents/Info" YENCommit)"
echo "verify_version=$(defaults read "${app}/Contents/Info" CFBundleShortVersionString)"
echo "verify_exe_sha256=$(shasum -a 256 "${app}/Contents/MacOS/yenverify" | cut -d' ' -f1)"
echo "marker=${prefix}-app"
`;
	return { name: `${prefix}-app`, script, seconds: 300 };
}

/** Names the sanitizer replaces; printed once, never committed. */
export function identifyScript(): string {
	return `set -e
mkdir -p "${RUN_DIR}/out"
echo "home=$HOME"
echo "user=$(id -un)"
echo "host=$(scutil --get LocalHostName 2>/dev/null || hostname -s)"
echo "hostname=$(hostname)"
echo "darwin_user=$(dirname "$(getconf DARWIN_USER_DIR)")"
echo "macos=$(sw_vers -productVersion)"
echo "build=$(sw_vers -buildVersion)"
echo "marker=identify"
`;
}

/** Install the collector programs into RUN_DIR. */
export function toolsScript(): string {
	return `set -e
mkdir -p "${RUN_DIR}/out"
${heredoc(`${RUN_DIR}/snap.pl`, SNAPSHOT_PL, "YEN_PL")}
${heredoc(`${RUN_DIR}/windows.js`, WINDOWS_JS, "YEN_JS")}
echo "marker=tools"
`;
}

/** Install a pushed fixture tarball into the home, after it is proven to be the committed fixture. */
export function fixtureScript(
	buildPath: string,
	tarSha: string,
	overlay: string[],
): string {
	if (!/^\/[A-Za-z0-9._/-]+$/.test(buildPath))
		throw new Error("unsafe build path");
	if (!/^[0-9a-f]{64}$/.test(tarSha)) throw new Error("bad tar digest");
	for (const line of overlay) {
		if (!/^[a-z-]+ = [A-Za-z0-9/._-]+$/.test(line))
			throw new Error(`unsafe config line ${line}`);
	}
	const F = `${RUN_DIR}/fixture`;
	const prefs = "Library/Preferences";
	return `set -e
test "$(shasum -a 256 "${RUN_DIR}/fixture.tgz" | cut -d' ' -f1)" = "${tarSha}"
echo "fixture_tar=verified"
mkdir -p "${F}"
tar -xzf "${RUN_DIR}/fixture.tgz" -C "${F}"
grep -rlF "${buildPath}" "${F}" | while IFS= read -r f; do B="${buildPath}" perl -pi -e 's/\\Q$ENV{B}\\E/$ENV{HOME}/g' "$f"; done
echo "fixture_build_path_left=$(grep -rlF "${buildPath}" "${F}" | wc -l | tr -d ' ')"
ditto "${F}" "$HOME"
for d in com.yenchat.yen com.yenchat.yen.debug; do
  rm -f "$HOME/${prefs}/$d.plist"
  defaults import "$d" "${F}/${prefs}/$d.plist"
done
n=0
find "${F}" -type f | while IFS= read -r f; do
  rel=\${f#${F}/}
  case "$rel" in ${prefs}/com.yenchat.yen*.plist) continue ;; esac
  cmp -s "$f" "$HOME/$rel" || echo "copy_mismatch=$rel"
done
echo "prefs_imported=$(defaults read com.yenchat.yen 2>/dev/null | grep -c ' = ' | tr -d ' ')"
${overlay.map((line) => `printf '%s\\n' '${line}' >> "$HOME/Library/Application Support/com.yenchat.yen/config.yen"`).join("\n")}
echo "overlay_lines=${overlay.length}"
echo "marker=fixture"
`;
}

/** Download, verify and install the app under test from a URL, with the expected SHA-256. */
export function installFromUrlScript(url: string, sha: string): string {
	if (!/^https:\/\/[A-Za-z0-9._/-]+\.dmg$/.test(url))
		throw new Error("unsafe artifact URL");
	if (!/^[0-9a-f]{64}$/.test(sha)) throw new Error("bad artifact digest");
	return `set -e
curl -fsSL --proto =https -o "${RUN_DIR}/app.dmg" "${url}"
${installDmgBody(sha)}`;
}

/** Install the app under test from a DMG already pushed to RUN_DIR/app.dmg. */
export function installPushedScript(sha: string): string {
	if (!/^[0-9a-f]{64}$/.test(sha)) throw new Error("bad artifact digest");
	return `set -e
${installDmgBody(sha)}`;
}

function installDmgBody(sha: string): string {
	return `test "$(shasum -a 256 "${RUN_DIR}/app.dmg" | cut -d' ' -f1)" = "${sha}"
echo "dmg_sha256=verified"
echo "quarantine=$(xattr "${RUN_DIR}/app.dmg" | grep -c quarantine || true)"
hdiutil attach -nobrowse -readonly -mountpoint "${RUN_DIR}/mnt" "${RUN_DIR}/app.dmg" > /dev/null
test ! -e "${APP_PATH}"
ditto "${RUN_DIR}/mnt/YEN.app" "${APP_PATH}"
hdiutil detach "${RUN_DIR}/mnt" > /dev/null
echo "gatekeeper=$(spctl -a -t exec "${APP_PATH}" > /dev/null 2>&1 && echo accepted || echo rejected)"
codesign --verify --deep --strict "${APP_PATH}"
echo "codesign=verified"
echo "bundle_id=$(defaults read "${APP_PATH}/Contents/Info.plist" CFBundleIdentifier)"
echo "version=$(defaults read "${APP_PATH}/Contents/Info.plist" CFBundleShortVersionString)"
echo "marker=install"
`;
}

/** Write the persistent-sessions preference as a Boolean before launch and read its type back. */
export function sessionsScript(on: boolean): string {
	return `set -e
defaults write com.yenchat.yen com.yenchat.yen.persistentSessions -bool ${on ? "true" : "false"}
echo "sessions_type=$(defaults read-type com.yenchat.yen com.yenchat.yen.persistentSessions | awk '{print $NF}')"
echo "sessions_value=$(defaults read com.yenchat.yen com.yenchat.yen.persistentSessions)"
echo "marker=sessions"
`;
}
