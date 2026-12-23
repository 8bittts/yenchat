// The Cursor key in a guest's Keychain (`_docs/16-rebuild.md` → Keychain,
// repair scripts and a 1x display in the guest, EPV-cursor-key-keychain). The
// probe is the app's own `TokenPlanConnection.swift` with a stand-in for
// Cursor's server, so its connect, refresh, disconnect and reset are the app's.
// It runs in the guest user's GUI session, where the login keychain is
// unlocked. After each step `security find-generic-password` looks for the
// item; it asks for no secret, so macOS has no prompt to show. The control
// skips each delete, and the checks after it must fail.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Fact, GuestStep, Steps } from "./guest-rows";
import { RUN_DIR } from "./guest-run";
import { compileForGuest, GUEST_ONLY } from "./guest-swift";

const APP = "yen-terminal/overlays/macos/Sources";
const USAGE = `${APP}/Features/TokenUsage`;
export const PROBE_MAIN = "scripts/rebuild/lib/keychain-probe.swift";
const GUARD = `${APP}/App/AppDelegate.swift`;
const WHOLE_FILES = [
	GUEST_ONLY,
	`${USAGE}/TokenPlanConnection.swift`,
	`${USAGE}/TokenPlanMeter.swift`,
	`${USAGE}/TokenRecord.swift`,
	`${USAGE}/TokenCodex.swift`,
	`${USAGE}/TokenOpenCode.swift`,
	`${USAGE}/UsageSQLite.swift`,
];
/** The app's sources that the probe holds; the record names their digests. */
export const PROBE_SOURCES = [PROBE_MAIN, GUARD, ...WHOLE_FILES];

export const BUNDLE_ID = "com.yenchat.yen";
/** The item that _docs/04-security.md documents. */
export const SERVICE = `${BUNDLE_ID}.token-usage`;
export const ACCOUNT = "cursor-plan";
/** The item of a verify copy, which no action of YEN's may touch. */
const NEIGHBOR = "com.yenchat.yenverify.token-usage";
const CONNECTED = "com.yenchat.yen.tokenUsage.cursorPlan";
const MADE_UP_KEY = "key_test_0000";
/** macOS keeps an item that another program made, and the menu must not say that it is gone. */
const REFUSED_DELETE = "Unlock the Keychain and try disconnecting again.";
const ONLY_ADDRESS = "https://api2.cursor.sh/";

const PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${BUNDLE_ID}</string></dict></plist>
`;

/** The app's test-host check, which one of its large files holds. */
export function guardSource(source: string): string {
	const start = source.indexOf("func isRunningUnderXCTest() -> Bool {");
	const end = source.indexOf("\n}\n", start);
	if (start < 0 || end < 0) throw new Error("isRunningUnderXCTest is missing");
	return `import Foundation\n${source.slice(start, end + 3)}`;
}

/** Compile the probe with the identifier of the app, so the item gets the app's name. */
export function compileProbe(root: string, work: string): string {
	const out = join(work, "probe");
	const guard = join(work, "guard.swift");
	const plist = join(work, "probe.plist");
	const main = join(work, "main.swift");
	writeFileSync(main, readFileSync(join(root, PROBE_MAIN)));
	writeFileSync(guard, guardSource(readFileSync(join(root, GUARD), "utf8")));
	writeFileSync(plist, PLIST);
	compileForGuest(
		out,
		[main, guard, ...WHOLE_FILES.map((path) => join(root, path))],
		["-sectcreate", "__TEXT", "__info_plist", plist],
	);
	return out;
}

const DIR = `${RUN_DIR}/rows`;
const LABEL = "yen.rows.keychain";

/** Each look for the item: its name, and what the job did just before. */
const LOOKS = [
	"before",
	"refused",
	"saved",
	"disconnected",
	"reset",
	"planted",
	"planted_disconnected",
] as const;
type Look = (typeof LOOKS)[number];

const find = `security find-generic-password -s "${SERVICE}" -a "${ACCOUNT}"`;

/** The job inside the GUI session. */
export function keychainJob(control: boolean): string {
	const remove = (mode: string, out: string) =>
		control
			? `echo skipped > "${DIR}/${out}.txt"`
			: `"${DIR}/probe" ${mode} "$KEY" > "${DIR}/${out}.txt" 2>&1`;
	return `KEY="${MADE_UP_KEY}"
look() {
  ${find} > "${DIR}/item-$1.txt" 2>&1
  echo "$1_exit=$?" >> "${DIR}/looks.txt"
  echo "$1_items=$(security dump-keychain 2> /dev/null | grep -cF '"svce"<blob>="${SERVICE}"')" >> "${DIR}/looks.txt"
  echo "$1_switch=$(defaults read ${BUNDLE_ID} ${CONNECTED} 2> /dev/null || echo none)" >> "${DIR}/looks.txt"
}
security add-generic-password -s "${NEIGHBOR}" -a "${ACCOUNT}" -w neighbor
look before
"${DIR}/probe" connect "$KEY" --refuse > "${DIR}/refuse.txt" 2>&1
look refused
"${DIR}/probe" connect "$KEY" > "${DIR}/connect.txt" 2>&1
look saved
"${DIR}/probe" refresh "$KEY" > "${DIR}/refresh.txt" 2>&1
${remove("disconnect", "disconnect")}
look disconnected
"${DIR}/probe" connect "$KEY" > "${DIR}/again.txt" 2>&1
${remove("reset", "reset")}
look reset
security add-generic-password -s "${SERVICE}" -a "${ACCOUNT}" -w planted
defaults write ${BUNDLE_ID} ${CONNECTED} -bool true
look planted
${remove("disconnect", "last")}
look planted_disconnected
security find-generic-password -s "${NEIGHBOR}" -a "${ACCOUNT}" > /dev/null 2>&1
echo "neighbor_exit=$?" >> "${DIR}/looks.txt"
echo "job=done" >> "${DIR}/looks.txt"
`;
}

function toolsStep(sha: string, control: boolean): string {
	if (!/^[0-9a-f]{64}$/.test(sha)) throw new Error("bad probe digest");
	return `set -e
mkdir -p "${DIR}"
test "$(shasum -a 256 "${RUN_DIR}/probe" | cut -d' ' -f1)" = "${sha}"
cp "${RUN_DIR}/probe" "${DIR}/probe"
chmod 755 "${DIR}/probe"
cat > "${DIR}/job.sh" <<'YEN_JOB'
${keychainJob(control)}YEN_JOB
/bin/sh -n "${DIR}/job.sh"
cat > "${DIR}/job.plist" <<'YEN_PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${LABEL}</string>
<key>ProgramArguments</key><array><string>/bin/sh</string><string>${DIR}/job.sh</string></array>
<key>RunAtLoad</key><true/>
</dict></plist>
YEN_PLIST
echo "marker=rr-probe"
`;
}

/** What each part of the probe printed, on one line each. */
const PARTS = [
	"refuse",
	"connect",
	"refresh",
	"disconnect",
	"again",
	"reset",
	"last",
];

const RUN = `set -e
launchctl bootstrap "gui/$(id -u)" "${DIR}/job.plist"
i=0
while ! grep -q '^job=done' "${DIR}/looks.txt" 2> /dev/null && [ $i -lt 240 ]; do sleep 0.5; i=$((i+1)); done
launchctl bootout "gui/$(id -u)/${LABEL}" 2> /dev/null || true
cat "${DIR}/looks.txt"
echo "item_service=$(sed -n 's/^ *"svce"<blob>="\\(.*\\)"$/\\1/p' "${DIR}/item-saved.txt")"
echo "item_account=$(sed -n 's/^ *"acct"<blob>="\\(.*\\)"$/\\1/p' "${DIR}/item-saved.txt")"
echo "item_class=$(sed -n 's/^class: "\\(.*\\)"$/\\1/p' "${DIR}/item-saved.txt")"
for part in ${PARTS.join(" ")}; do echo "said_$part=$(paste -sd';' - < "${DIR}/$part.txt")"; done
echo "marker=rr-keychain"
`;

export function keychainSteps(sha: string, control: boolean): GuestStep[] {
	return [
		{ name: "rr-probe", script: toolsStep(sha, control), seconds: 60 },
		{ name: "rr-keychain", script: RUN, seconds: 200 },
	];
}

/** `security` exits 44 when it finds no such item. */
const ABSENT = "44";

export function judgeKeychain(steps: Steps): Fact[] {
	const kv = steps["rr-keychain"] ?? {};
	const exit = (look: Look) => kv[`${look}_exit`] ?? "none";
	const count = (look: Look) => kv[`${look}_items`] ?? "none";
	const gone = (look: Look) => exit(look) === ABSENT && count(look) === "0";
	const said = (part: string) => (kv[`said_${part}`] ?? "").split(";");
	const seen = (look: Look) =>
		`find exits ${exit(look)}, items ${count(look)}, switch ${kv[`${look}_switch`] ?? "none"}`;
	const requests = PARTS.flatMap(said).filter((l) => l.startsWith("request="));
	const removed = (fact: string, look: Look, part: string, end: string) => ({
		fact,
		holds:
			gone(look) && kv[`${look}_switch`] === "none" && said(part).includes(end),
		observed: seen(look),
	});
	return [
		{
			fact: "nothing-before",
			holds: gone("before") && kv.job === "done",
			observed: `${seen("before")}, job ${kv.job ?? "cut"}`,
		},
		{
			fact: "refused-key-not-stored",
			holds: gone("refused") && said("refuse").includes("connected=false"),
			observed: seen("refused"),
		},
		{
			fact: "key-saved-as-one-item",
			holds:
				exit("saved") === "0" &&
				count("saved") === "1" &&
				kv.saved_switch === "1" &&
				kv.item_class === "genp" &&
				kv.item_service === SERVICE &&
				kv.item_account === ACCOUNT &&
				said("connect").includes("connected=true"),
			observed: `${seen("saved")}, ${kv.item_class} ${kv.item_service} ${kv.item_account}`,
		},
		{
			fact: "key-read-back",
			holds:
				said("refresh").some(
					(l) =>
						l.includes("exchange_user_api_key") && l.includes("bearer=key"),
				) && said("refresh").includes("message=none"),
			observed: said("refresh").join("; "),
		},
		{
			fact: "one-address-no-cookie",
			holds:
				requests.length > 0 &&
				requests.every(
					(l) =>
						l.startsWith(`request=POST ${ONLY_ADDRESS}`) &&
						/ bearer=(?:key|session) cookie=none$/.test(l),
				),
			observed: `${requests.length} requests to ${[...new Set(requests.map((l) => l.split(" ")[1]))].join(", ")}`,
		},
		removed(
			"disconnect-removes",
			"disconnected",
			"disconnect",
			"connected=false",
		),
		removed("reset-removes", "reset", "reset", "removed=true"),
		{
			fact: "refused-delete-is-told",
			holds:
				["planted", "planted_disconnected"].every(
					(look) => exit(look as Look) === "0",
				) &&
				kv.planted_disconnected_switch === "1" &&
				said("last").includes("connected=true") &&
				said("last").includes(`message=${REFUSED_DELETE}`),
			observed: `${seen("planted_disconnected")}, ${said("last").join("; ")}`,
		},
		{
			fact: "neighbor-kept",
			holds: kv.neighbor_exit === "0",
			observed: `find exits ${kv.neighbor_exit ?? "none"} for ${NEIGHBOR}`,
		},
	];
}

/** The facts that a run without the deletes must break. */
export const KEYCHAIN_CONTROL = [
	"disconnect-removes",
	"reset-removes",
	"refused-delete-is-told",
];
