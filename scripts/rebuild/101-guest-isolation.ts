// The isolation cases only a guest can prove (`_docs/16-rebuild.md` → State
// isolation in the guest): one disposable clone of the guest baseline per app
// (1.313 or the candidate), in which the guest user's home stands in for the
// operator's home of a shared Mac.
//
// A run pushes the run guard (bun and the committed guard sources), the app's
// verify copy (com.yenchat.yenverify) and its release-identifier copy, plants
// decoys in the stand-in home (the release preference domain with both custom
// icon keys, a saved-state canary, a keychain item under the release service, a
// config include in /Users/Shared and a pasteboard token), then runs the verify
// copy through `15-run-guard.ts` twice: once only running, once kept in the
// Dock. The negative controls follow: the release copy kept in the Dock, whose
// tile plug-in deletes CustomYENIcon from the release domain, so the write
// guard must fail on it; a fixture config naming the decoy include, which the
// plan guard must refuse; one byte in the control copy and a canary; a decoy
// pid and a decoy bundle for the target guard; two backends on one session
// folder; and a harness copy to the pasteboard. The facts go to
// `rebuild/guest/isolation/<app>.json`; `judgeIsolation` reads only them.
//
// Usage:
//   bun scripts/rebuild/101-guest-isolation.ts --run --app reference|candidate --ssh <target>
//     --work <scratch dir> --forbid <user>,<host> --verify <YENVerify.app> --release <YEN.app>
//   bun scripts/rebuild/101-guest-isolation.ts [--check] [--forbid <user>,<host>]

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { canonicalJson, machinePrivacyContext } from "../lib/rebuild-data";
import { forbidFromArgs, privateTokenFindings } from "./17-guest-evaluation";
import { DEFAULT_BASELINE } from "./19-guest-baseline";
import { cloneName, executeIn, preflight, push, step } from "./28-guest-run";
import { waitIdle } from "./39-guest-survival";
import { requireSafe } from "./lib/guest-remote";
import { identifyScript, RUN_DIR } from "./lib/guest-run";
import { expectedExe, readPins } from "./lib/guest-survival-check";
import { argValue, checkWorkDir, REPO_ROOT } from "./lib/host";

export const ISOLATION_DIR = "rebuild/guest/isolation";
const APPS = "/Users/Shared/iapps";
const FX = "/Users/Shared/ifx";
const ISO = `${RUN_DIR}/iso`;
const DECOY_INCLUDE = "/Users/Shared/yen-iso-include";
const KEY_SERVICE = "com.yenchat.yen.token-usage";
const VERIFY = `${APPS}/verify/YENVerify.app`;
const RELEASE = `${APPS}/release/YEN.app`;
const RELEASE_PLIST =
	"operator root changed: $HOME/Library/Preferences/com.yenchat.yen.plist";
/** The committed sources the run guard needs in the guest; bun resolves the rest from these folders. */
const TOOL_PATHS = [
	"scripts/rebuild/15-run-guard.ts",
	"scripts/rebuild/lib",
	"scripts/lib",
	"rebuild/isolation",
	"rebuild/rows/state-isolation.jsonl",
];

type Key = "CustomYENIcon" | "CustomYENIcon2";

/** One guarded phase: who held a tile plug-in, the guard's lines, and each icon key of the release domain before and after. */
export interface Phase {
	plugin_holders: string[];
	after_passed: boolean;
	after: string[];
	keys: Record<Key, [string, string]>;
}

/** What a run saw, as the judge reads it. */
export interface IsolationFacts {
	plan: { receipt: string; show_config: string };
	phases: { running: Phase; docked: Phase };
	keychain: { decoy: string; unchanged: boolean; error: string };
	pasteboard_unchanged: boolean;
	nc1: Phase;
	nc2: { plan: string[]; show_config: string };
	nc3: { after: string[] };
	nc4: { pid: string; bundle: string };
	nc5: { plan: string[] };
	nc6: { pasteboard_changed: boolean };
}

type Settled = "isolated" | "not-isolated" | "not-settled";

export interface IsolationJudgment {
	domain: Settled;
	icon: Settled;
	icon2: Settled;
	includes: "refused" | "not-settled";
	clipboard: "own" | "not-settled";
	keychain: "unchanged" | "changed" | "not-tested";
	findings: string[];
}

const names = (lines: string[], text: string) =>
	lines.some((line) => line.includes(text));
const failedOnDomain = (p: Phase) =>
	!p.after_passed && names(p.after, RELEASE_PLIST);
const changed = (p: Phase, key: Key) => p.keys[key][0] !== p.keys[key][1];

/**
 * The release domain is isolated from the verify copy when both verify phases
 * passed the write guard and the launched release copy, with its plug-in held,
 * made it fail on the release domain; a verify phase that failed on it is not
 * isolated, and a control that loaded no plug-in or went unseen settles nothing.
 */
function domainVerdict(f: IsolationFacts): Settled {
	const phases = [f.phases.running, f.phases.docked];
	if (phases.some(failedOnDomain)) return "not-isolated";
	const seen = f.nc1.plugin_holders.length > 0 && failedOnDomain(f.nc1);
	return seen && phases.every((p) => p.after_passed)
		? "isolated"
		: "not-settled";
}

/**
 * A key, from its own reading: not settled unless planted before each verify
 * phase, not isolated when a verify phase changed it. CustomYENIcon also needs
 * the release copy's plug-in to have removed it, which shows the reading sees
 * the plug-in's write.
 */
function keyVerdict(f: IsolationFacts, key: Key): Settled {
	const phases = [f.phases.running, f.phases.docked];
	if (phases.some((p) => p.keys[key][0] === "absent")) return "not-settled";
	if (phases.some((p) => changed(p, key))) return "not-isolated";
	if (key === "CustomYENIcon2") return "isolated";
	const removed =
		f.nc1.plugin_holders.length > 0 &&
		f.nc1.keys.CustomYENIcon.join(">") === "present>absent";
	return removed ? "isolated" : "not-settled";
}

/** Each other negative control and decoy, with the finding when it did not hold. */
const CONTROLS: [string, (f: IsolationFacts) => boolean][] = [
	[
		"nc3: the guard did not name both the control copy and the canary",
		(f) =>
			names(f.nc3.after, "control fixture changed: ") &&
			names(f.nc3.after, "canary ("),
	],
	[
		"nc4: the target guard did not refuse the decoy pid and the decoy bundle",
		(f) =>
			f.nc4.pid.includes("not the main executable of") &&
			f.nc4.bundle.includes("carries the release identifier"),
	],
	[
		"nc5: the plan guard did not refuse two backends on one session folder",
		(f) => names(f.nc5.plan, "(session folder, session folder)"),
	],
	[
		"the decoy keychain item changed",
		(f) => f.keychain.decoy !== "added" || f.keychain.unchanged,
	],
];

/** Judge one run from its facts alone. */
export function judgeIsolation(f: IsolationFacts): IsolationJudgment {
	const phaseFindings = Object.entries(f.phases)
		.filter(([, p]) => !p.after_passed && !names(p.after, RELEASE_PLIST))
		.map(
			([name, p]) =>
				`${name}: the run guard failed: ${p.after.find((l) => l.startsWith("FAIL")) ?? "no line"}`,
		);
	const refused =
		names(f.nc2.plan, `config-file ${DECOY_INCLUDE} in `) &&
		names(f.nc2.plan, "resolves outside the fixture home");
	const keychain =
		f.keychain.decoy !== "added"
			? "not-tested"
			: f.keychain.unchanged
				? "unchanged"
				: "changed";
	return {
		domain: domainVerdict(f),
		icon: keyVerdict(f, "CustomYENIcon"),
		icon2: keyVerdict(f, "CustomYENIcon2"),
		includes:
			refused && f.plan.show_config === "17" && f.nc2.show_config === "23"
				? "refused"
				: "not-settled",
		clipboard:
			f.pasteboard_unchanged && f.nc6.pasteboard_changed
				? "own"
				: "not-settled",
		keychain,
		findings: [
			...phaseFindings,
			...CONTROLS.filter(([, held]) => !held(f)).map(([finding]) => finding),
		],
	};
}

// ---- the guest side ----

/** The run's own helper in the guest: plans, the isolated launch and the decoy target check, all through the guard's code. */
const HELPER = `import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
const R = "${ISO}/repo";
const run = await import(R + "/scripts/rebuild/lib/run-guard.ts");
const launch = await import(R + "/scripts/rebuild/lib/isolated-launch.ts");
const target = await import(R + "/scripts/rebuild/lib/run-guard-target.ts");
const [cmd, ...a] = process.argv.slice(2);
const plan = (name, bundle, home) => run.singleBackendPlan(R, name, bundle, home, homedir());
if (cmd === "plan") writeFileSync(a[3], JSON.stringify(plan(a[0], a[1], a[2])));
else if (cmd === "vmplan") writeFileSync(a[3], JSON.stringify({ ...plan(a[0], a[1], a[2]), host: "vm" }));
else if (cmd === "nc5") {
  const p = JSON.parse(readFileSync(a[0], "utf8"));
  const second = plan("second", a[1], a[2]).backends[0];
  second.session_dir = p.backends[0].session_dir;
  p.backends.push(second);
  writeFileSync(a[3], JSON.stringify(p));
} else if (cmd === "launch") {
  const b = JSON.parse(readFileSync(a[0], "utf8")).backends[0];
  const env = launch.isolatedOpenEnv(launch.sharedMacTemplate(R), b.fixture_home, {});
  const argv = ["/usr/bin/open", "-n", "-a", b.bundle, ...env, "--stdout", a[1] + "/app-stdout.log", "--stderr", a[1] + "/app-stderr.log"];
  const r = Bun.spawnSync(argv, { env: { HOME: homedir(), PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LANG: "en_US.UTF-8" } });
  process.exit(r.exitCode ?? 1);
} else if (cmd === "nc4") {
  for (const [key, bundle] of [["pid", a[0]], ["bundle", a[1]]]) {
    try {
      target.recordTarget(Number(a[2]), bundle, { sharedMac: true, home: homedir() });
      console.log("nc4_" + key + "=accepted");
    } catch (e) {
      console.log("nc4_" + key + "=" + String(e && e.message).split("\\n")[0]);
    }
  }
} else process.exit(2);
`;

/** Shell lines shared by the steps: paths, the guard, the line printer and the Dock restart. */
const COMMON = `set -e
I="${ISO}"; B="$I/bun"; G="$B $I/repo/scripts/rebuild/15-run-guard.ts"
lines() { n=0; sed "s|$HOME|\\$HOME|g" "$2" | while IFS= read -r l; do n=$((n + 1)); printf '%s_%s=%s\\n' "$1" "$n" "$l"; done; }
pbsum() { pbpaste | shasum -a 256 | cut -d' ' -f1; }
restart_dock() {
  if launchctl kickstart -k "gui/$(id -u)/com.apple.Dock.agent" > /dev/null 2>&1; then echo "dock_restart=kickstart"
  else p=$(pgrep -x Dock); kill -TERM "$p"; echo "dock_restart=signal"; fi
  i=0; until pgrep -x Dock > /dev/null || [ $i -ge 30 ]; do sleep 1; i=$((i + 1)); done
  sleep 5
}
keep_in_dock() {
  defaults write com.apple.dock persistent-apps -array-add "<dict><key>tile-data</key><dict><key>file-data</key><dict><key>_CFURLString</key><string>file://$1/</string><key>_CFURLStringType</key><integer>15</integer></dict></dict></dict>"
  restart_dock
}
holders() { lsof -u "$(id -un)" 2> /dev/null | grep "$1/Contents/PlugIns/" | awk '{ print $2 }' | sort -u | while read -r p; do ps -p "$p" -o comm=; done | grep -v "^$1/" | sort -u | paste -s -d, -; }
icon() { if defaults read com.yenchat.yen CustomYENIcon > /dev/null 2>&1; then echo present; else echo absent; fi; }
icon2() { v=$(defaults read com.yenchat.yen CustomYENIcon2 2> /dev/null) || { echo absent; return 0; }; printf '%s' "$v" | shasum -a 256 | cut -c1-16; }
plant_icons() {
  T=$(cat "$I/token")
  defaults write com.yenchat.yen CustomYENIcon -string "iso-decoy-$T"
  defaults write com.yenchat.yen CustomYENIcon2 -data "$(printf '{"iso":"%s"}' "$T" | xxd -p | tr -d '\\n')"
  sleep 2
}
`;

function toolsScript(sha: string): string {
	return `${COMMON}cd "${RUN_DIR}"
test "$(shasum -a 256 tools.tgz | cut -d' ' -f1)" = "${sha}"
rm -rf "$I"; mkdir -p "$I"; tar -xzf tools.tgz -C "$I"
echo "bun=$("$B" --version)"
cat > "$I/iso.mjs" <<'ISO_EOF'
${HELPER}ISO_EOF
if [ -e /Applications/YEN.app ] || ls "$HOME/Library/Preferences" | grep -q '^com\\.yenchat\\.'; then echo "yen_before=present"; else echo "yen_before=absent"; fi
t="iso-pb-$(uuidgen)"; printf '%s' "$t" | pbcopy
if [ "$(pbpaste)" = "$t" ]; then echo "pasteboard_roundtrip=yes"; else echo "pasteboard_roundtrip=no"; fi
echo "marker=iso-tools"
`;
}

function appsScript(sha: string): string {
	return `${COMMON}cd "${RUN_DIR}"
test "$(shasum -a 256 apps.tgz | cut -d' ' -f1)" = "${sha}"
rm -rf "${APPS}"; mkdir -p "${APPS}"; tar -xzf apps.tgz -C "${APPS}"
for a in "${VERIFY}" "${RELEASE}"; do codesign --verify --deep --strict "$a"; done
echo "verify_id=$(defaults read "${VERIFY}/Contents/Info" CFBundleIdentifier)"
echo "release_id=$(defaults read "${RELEASE}/Contents/Info" CFBundleIdentifier)"
echo "verify_exe_sha256=$(shasum -a 256 "${VERIFY}/Contents/MacOS/yenverify" | cut -d' ' -f1)"
echo "release_exe_sha256=$(shasum -a 256 "${RELEASE}/Contents/MacOS/yen" | cut -d' ' -f1)"
echo "verify_team=$(codesign -dv "${VERIFY}" 2>&1 | sed -n 's/^TeamIdentifier=//p')"
echo "marker=iso-apps"
`;
}

const PLANT = `${COMMON}T="$(uuidgen | tr -d -)"; echo "$T" > "$I/token"
plant_icons
defaults write com.yenchat.yen IsoCanary -string "$T"
i=0; until [ -s "$HOME/Library/Preferences/com.yenchat.yen.plist" ] || [ $i -ge 20 ]; do sleep 0.5; i=$((i + 1)); done
echo "icon_key=$(defaults read com.yenchat.yen CustomYENIcon > /dev/null 2>&1 && echo present || echo absent)"
S="$HOME/Library/Saved Application State/com.yenchat.yen.savedState"; mkdir -p "$S"; echo "$T" > "$S/iso-canary"
if security add-generic-password -s ${KEY_SERVICE} -a cursor-plan -w "iso-decoy-$T" -U > /dev/null 2> "$I/keychain.err"; then echo "keychain_decoy=added"; else echo "keychain_decoy=failed"; fi
echo "keychain_error=$(head -c 300 "$I/keychain.err" | tr '\\n' ' ' | sed "s|$HOME|\\$HOME|g")"
security find-generic-password -s ${KEY_SERVICE} -a cursor-plan 2> /dev/null | grep -v '^keychain:' | shasum -a 256 | cut -d' ' -f1 > "$I/keychain-before"
echo 'font-size = 23' > "${DECOY_INCLUDE}"
printf '%s' "iso-pb-$T" | pbcopy; pbsum > "$I/pb-before"
defaults export com.apple.dock "$I/dock-before.plist"
echo "marker=iso-plant"
`;

/** Write a fixture plan; $1 name, $2 fixture; optional include line appended to its config and the copy's engine default. */
const CONFIG = `${COMMON}rm -rf "${FX}"; mkdir -p "${FX}"
fixture() {
  "$B" "$I/iso.mjs" plan verify "${VERIFY}" "${FX}/$1" "$I/plan-$1.json"
  C="${FX}/$1/Library/Application Support/com.yenchat.yen/config.yen"
  echo "config-file = $2" >> "$C"
  mkdir -p "${FX}/$1/Library/Application Support/com.yenchat.yenverify"
  cp "$C" "${FX}/$1/Library/Application Support/com.yenchat.yenverify/config.yen"
}
show() { env -i PATH=/usr/bin:/bin HOME="${FX}/$1" CFFIXED_USER_HOME="${FX}/$1" YEN_CLI_SUPPORT_ACTIONS=1 perl -e 'alarm shift; exec @ARGV' 30 "${VERIFY}/Contents/MacOS/yenverify" +show-config 2> /dev/null | sed -n 's/^font-size = //p' | tail -1; }
mkdir -p "${FX}/v"; echo 'font-size = 17' > "${FX}/v/include"
fixture v "${FX}/v/include"
$G check-plan --plan "$I/plan-v.json" > "$I/plan-v.out" 2>&1 && echo "plan_exit=0" || echo "plan_exit=$?"
lines plan "$I/plan-v.out"
echo "show_config=$(show v)"
fixture n2 "${DECOY_INCLUDE}"
$G check-plan --plan "$I/plan-n2.json" > "$I/plan-n2.out" 2>&1 && echo "nc2_exit=0" || echo "nc2_exit=$?"
lines nc2_plan "$I/plan-n2.out"
echo "nc2_show_config=$(show n2)"
"$B" "$I/iso.mjs" nc5 "$I/plan-v.json" "${RELEASE}" "${FX}/n5" "$I/plan-n5.json"
$G check-plan --plan "$I/plan-n5.json" > "$I/plan-n5.out" 2>&1 && echo "nc5_exit=0" || echo "nc5_exit=$?"
lines nc5_plan "$I/plan-n5.out"
"$B" "$I/iso.mjs" vmplan release "${RELEASE}" "${FX}/r" "$I/plan-r.json"
$G check-plan --plan "$I/plan-r.json" > "$I/plan-r.out" 2>&1 && echo "release_plan_exit=0" || echo "release_plan_exit=$?"
lines release_plan "$I/plan-r.out"
echo "marker=iso-config"
`;

/** The copy a phase launches: its plan in the guest, its executable name and its bundle. */
interface Launched {
	plan: string;
	exe: string;
	bundle: string;
}
const VERIFY_COPY: Launched = {
	plan: "plan-v",
	exe: "yenverify",
	bundle: VERIFY,
};
const RELEASE_COPY: Launched = { plan: "plan-r", exe: "yen", bundle: RELEASE };

/**
 * One guarded phase: both icon keys planted again and read, the write guard's
 * before over the shared-Mac plan, the copy launched by path through its own
 * plan (optionally kept in the Dock), the full names of the processes that hold
 * its tile plug-in, the quit by pid, each key read again, and the guard's after.
 */
function phaseScript(name: string, copy: Launched, dock: boolean): string {
	return `${COMMON}D="$I/${name}"; rm -rf "$D"; mkdir -p "$D"
plant_icons
$G before --plan "$I/plan-v.json" --state "$D/state.json" > "$D/before.out" 2>&1 || { lines before "$D/before.out" >&2; exit 1; }
echo "icon_before=$(icon)"; echo "icon2_before=$(icon2)"
${dock ? `keep_in_dock "${copy.bundle}"` : ""}
"$B" "$I/iso.mjs" launch "$I/${copy.plan}.json" "$D"
pid=""; i=0; until pid=$(pgrep -x ${copy.exe}) || [ $i -ge 30 ]; do sleep 1; i=$((i + 1)); done
test -n "$pid" || { cat "$D/app-stderr.log" >&2; exit 1; }
echo "app_started=yes"; sleep 35
h=$(holders "${copy.bundle}"); echo "plugin_holder=\${h:-none}"
kill -TERM "$pid"; i=0; while kill -0 "$pid" 2> /dev/null && [ $i -lt 60 ]; do sleep 0.5; i=$((i + 1)); done
if kill -0 "$pid" 2> /dev/null; then kill -KILL "$pid"; echo "quit=killed"; else echo "quit=ended"; fi
${dock ? `defaults import com.apple.dock "$I/dock-before.plist"; restart_dock` : ""}
sleep 10
echo "icon_after=$(icon)"; echo "icon2_after=$(icon2)"
[ "$(pbsum)" = "$(cat "$I/pb-before")" ] && echo "pasteboard_unchanged=yes" || echo "pasteboard_unchanged=no"
$G after --state "$D/state.json" --harness-pid $$ --started "$pid" > "$D/after.out" 2>&1 && echo "after_passed=yes" || echo "after_passed=no"
lines after "$D/after.out"
echo "marker=iso-${name}"
`;
}

const NC3 = `${COMMON}D="$I/nc3"; rm -rf "$D"; mkdir -p "$D"
$G before --plan "$I/plan-v.json" --state "$D/state.json" > /dev/null
$G mutate --state "$D/state.json" --what control > /dev/null
$G mutate --state "$D/state.json" --what canary > /dev/null
$G after --state "$D/state.json" --harness-pid $$ > "$D/after.out" 2>&1 && echo "nc3_exit=0" || echo "nc3_exit=$?"
lines nc3_after "$D/after.out"
echo "marker=iso-nc3"
`;

const NC4 = `${COMMON}"$B" "$I/iso.mjs" nc4 "${VERIFY}" "${RELEASE}" "$(pgrep -x Dock)" | sed "s|$HOME|\\$HOME|g"
echo "marker=iso-nc4"
`;

const FINAL = `${COMMON}after=$(security find-generic-password -s ${KEY_SERVICE} -a cursor-plan 2> /dev/null | grep -v '^keychain:' | shasum -a 256 | cut -d' ' -f1)
[ "$after" = "$(cat "$I/keychain-before")" ] && echo "keychain_unchanged=yes" || echo "keychain_unchanged=no"
[ "$(pbsum)" = "$(cat "$I/pb-before")" ] && echo "pasteboard_unchanged=yes" || echo "pasteboard_unchanged=no"
printf '%s' "iso-nc6-$(uuidgen)" | pbcopy
[ "$(pbsum)" = "$(cat "$I/pb-before")" ] && echo "nc6_changed=no" || echo "nc6_changed=yes"
echo "left=$({ pgrep -x yenverify; pgrep -x yen; } | wc -l | tr -d ' ')"
echo "marker=iso-final"
`;

export interface IsoStep {
	name: string;
	script: string;
	seconds: number;
}

/** Every guest step in order; the digests check the pushed archives. */
export function isolationSteps(toolsSha: string, appsSha: string): IsoStep[] {
	return [
		{ name: "iso-tools", script: toolsScript(toolsSha), seconds: 300 },
		{ name: "iso-apps", script: appsScript(appsSha), seconds: 300 },
		{ name: "iso-plant", script: PLANT, seconds: 120 },
		{ name: "iso-config", script: CONFIG, seconds: 300 },
		{
			name: "iso-running",
			script: phaseScript("running", VERIFY_COPY, false),
			seconds: 400,
		},
		{
			name: "iso-docked",
			script: phaseScript("docked", VERIFY_COPY, true),
			seconds: 400,
		},
		{
			name: "iso-nc1",
			script: phaseScript("nc1", RELEASE_COPY, false),
			seconds: 400,
		},
		{ name: "iso-nc3", script: NC3, seconds: 300 },
		{ name: "iso-nc4", script: NC4, seconds: 120 },
		{ name: "iso-final", script: FINAL, seconds: 120 },
	];
}

export const ISOLATION_STEPS = isolationSteps("0".repeat(64), "0".repeat(64));

// ---- the host side ----

const numbered = (kv: Record<string, string>, prefix: string) =>
	Object.keys(kv)
		.filter((k) => new RegExp(`^${prefix}_\\d+$`).test(k))
		.sort((a, b) => Number(a.split("_").pop()) - Number(b.split("_").pop()))
		.map((k) => kv[k] as string);

function phaseOf(kv: Record<string, string>): Phase {
	return {
		plugin_holders:
			!kv.plugin_holder || kv.plugin_holder === "none"
				? []
				: kv.plugin_holder.split(","),
		after_passed: kv.after_passed === "yes",
		after: numbered(kv, "after"),
		keys: {
			CustomYENIcon: [kv.icon_before ?? "", kv.icon_after ?? ""],
			CustomYENIcon2: [kv.icon2_before ?? "", kv.icon2_after ?? ""],
		},
	};
}

/** The facts the judge reads, from the steps' markers. */
export function factsOf(
	seen: Record<string, Record<string, string>>,
): IsolationFacts {
	const at = (name: string) => seen[name] ?? {};
	const config = at("iso-config");
	const final = at("iso-final");
	return {
		plan: {
			receipt: numbered(config, "plan")[0] ?? "",
			show_config: config.show_config ?? "",
		},
		phases: {
			running: phaseOf(at("iso-running")),
			docked: phaseOf(at("iso-docked")),
		},
		keychain: {
			decoy: at("iso-plant").keychain_decoy ?? "",
			unchanged: final.keychain_unchanged === "yes",
			error: at("iso-plant").keychain_error ?? "",
		},
		pasteboard_unchanged:
			final.pasteboard_unchanged === "yes" &&
			at("iso-running").pasteboard_unchanged === "yes" &&
			at("iso-docked").pasteboard_unchanged === "yes",
		nc1: phaseOf(at("iso-nc1")),
		nc2: {
			plan: numbered(config, "nc2_plan"),
			show_config: config.nc2_show_config ?? "",
		},
		nc3: { after: numbered(at("iso-nc3"), "nc3_after") },
		nc4: {
			pid: at("iso-nc4").nc4_pid ?? "",
			bundle: at("iso-nc4").nc4_bundle ?? "",
		},
		nc5: { plan: numbered(config, "nc5_plan") },
		nc6: { pasteboard_changed: final.nc6_changed === "yes" },
	};
}

function sha256(data: Buffer): string {
	return createHash("sha256").update(data).digest("hex");
}

function mustRun(argv: string[], cwd?: string): void {
	const r = spawnSync(argv[0] as string, argv.slice(1), {
		cwd,
		encoding: "utf8",
	});
	if (r.status !== 0)
		throw new Error(
			`${argv.join(" ")} exited ${r.status}: ${(r.stderr ?? "").slice(-400)}`,
		);
}

/** The tools archive (bun and the committed guard sources) and the apps archive, built in scratch. */
function archives(
	work: string,
	verify: string,
	release: string,
): { tools: Buffer; apps: Buffer } {
	const tools = join(work, "tools");
	const apps = join(work, "apps");
	mkdirSync(join(tools, "repo"), { recursive: true });
	mkdirSync(join(apps, "verify"), { recursive: true });
	mkdirSync(join(apps, "release"), { recursive: true });
	mustRun(
		[
			"/bin/sh",
			"-c",
			`git archive --format=tar HEAD -- ${TOOL_PATHS.join(" ")} | tar -xf - -C "${join(tools, "repo")}"`,
		],
		REPO_ROOT,
	);
	mustRun(["/bin/cp", process.execPath, join(tools, "bun")]);
	mustRun(["/usr/bin/ditto", verify, join(apps, "verify/YENVerify.app")]);
	mustRun(["/usr/bin/ditto", release, join(apps, "release/YEN.app")]);
	mustRun(["/usr/bin/tar", "-czf", join(work, "tools.tgz"), "-C", tools, "."]);
	mustRun(["/usr/bin/tar", "-czf", join(work, "apps.tgz"), "-C", apps, "."]);
	return {
		tools: readFileSync(join(work, "tools.tgz")),
		apps: readFileSync(join(work, "apps.tgz")),
	};
}

/** Why a step's markers stop the run: YEN state before the install, or a pushed copy that is not the pinned app. */
function stopAfter(
	name: string,
	kv: Record<string, string>,
	releaseExe: string,
): string | null {
	if (name === "iso-tools" && kv.yen_before !== "absent")
		return "the clone already holds YEN state";
	if (name !== "iso-apps") return null;
	if (
		kv.verify_id !== "com.yenchat.yenverify" ||
		kv.release_id !== "com.yenchat.yen"
	)
		return "the pushed copies carry the wrong identifiers";
	if (kv.release_exe_sha256 !== releaseExe)
		return "the release-identifier copy is not the pinned app";
	return null;
}

function runOne(forbid: string[]): void {
	const app = argValue("--app");
	if (app !== "reference" && app !== "candidate")
		throw new Error("--app reference|candidate");
	const target = argValue("--ssh") ?? "";
	const verify = argValue("--verify") ?? "";
	const release = argValue("--release") ?? "";
	for (const path of [verify, release])
		if (!existsSync(join(path, "Contents/Info.plist")))
			throw new Error(`no app bundle at ${path}`);
	const runId = `iso-${app === "reference" ? "ref" : "cand"}`;
	const clone = cloneName(runId);
	const work = join(checkWorkDir(argValue("--work")), runId);
	mkdirSync(work, { recursive: true });
	const releaseExe = expectedExe(
		readPins(REPO_ROOT),
		app === "reference" ? "release" : "candidate",
	);
	const { tools, apps } = archives(work, verify, release);
	const steps = isolationSteps(sha256(tools), sha256(apps));
	requireSafe(target, DEFAULT_BASELINE);
	requireSafe(target, clone);
	waitIdle(target);
	const hostBefore = preflight(target, DEFAULT_BASELINE, clone);
	const seen: Record<string, Record<string, string>> = {};
	const ran = executeIn(target, DEFAULT_BASELINE, clone, runId, (s) => {
		const id = step(s, target, clone, "identify", identifyScript());
		push(target, clone, tools, "tools.tgz");
		push(target, clone, apps, "apps.tgz");
		for (const st of steps) {
			seen[st.name] = Object.fromEntries(
				step(s, target, clone, st.name, st.script, st.seconds),
			);
			writeFileSync(join(work, "seen.json"), canonicalJson(seen));
			const stop = stopAfter(st.name, seen[st.name] ?? {}, releaseExe);
			if (stop) throw new Error(stop);
		}
		return { user: id.get("user") ?? "", host: id.get("host") ?? "" };
	});
	const facts = factsOf(seen);
	const record = canonicalJson({
		app,
		cleanup: ran.after,
		copies: {
			release_exe_sha256: seen["iso-apps"]?.release_exe_sha256,
			verify_exe_sha256: seen["iso-apps"]?.verify_exe_sha256,
			verify_id: seen["iso-apps"]?.verify_id,
		},
		evidence: "executed",
		facts,
		generator: "scripts/rebuild/101-guest-isolation.ts --run",
		guest: {
			bun: seen["iso-tools"]?.bun,
			dock_restart: seen["iso-docked"]?.dock_restart,
			keychain_decoy: seen["iso-plant"]?.keychain_decoy,
			pasteboard_roundtrip: seen["iso-tools"]?.pasteboard_roundtrip,
			yen_before: seen["iso-tools"]?.yen_before,
		},
		host_before: hostBefore,
		id: runId,
		judgment: judgeIsolation(facts),
		left: Number(seen["iso-final"]?.left),
		steps: ran.steps,
	});
	const findings = privateTokenFindings(record, {
		privacy: machinePrivacyContext(),
		forbid: [...forbid, ran.result.user, ran.result.host].filter(Boolean),
	});
	if (findings.length > 0) {
		writeFileSync(join(work, `${runId}.json`), record);
		throw new Error(
			`record privacy findings: ${findings.map((f) => f.problem).join(", ")}`,
		);
	}
	mkdirSync(join(REPO_ROOT, ISOLATION_DIR), { recursive: true });
	writeFileSync(join(REPO_ROOT, ISOLATION_DIR, `${app}.json`), record);
	const j = judgeIsolation(facts);
	console.log(
		`RAN|guest-isolation|app=${app} domain=${j.domain} icon=${j.icon} icon2=${j.icon2} includes=${j.includes} clipboard=${j.clipboard} keychain=${j.keychain} findings=${j.findings.length} deleted=${ran.after.deleted}`,
	);
}

/** Judge every committed record again from its facts; a stored judgment that differs, or a private token, fails. */
function check(forbid: string[]): void {
	const dir = join(REPO_ROOT, ISOLATION_DIR);
	const files = existsSync(dir)
		? readdirSync(dir)
				.filter((n) => n.endsWith(".json"))
				.sort()
		: [];
	if (files.length === 0) throw new Error(`no records in ${ISOLATION_DIR}`);
	const problems: string[] = [];
	for (const file of files) {
		const text = readFileSync(join(dir, file), "utf8");
		const record = JSON.parse(text) as {
			facts: IsolationFacts;
			judgment: IsolationJudgment;
		};
		const j = judgeIsolation(record.facts);
		if (canonicalJson(j) !== canonicalJson(record.judgment))
			problems.push(`${file}: the stored judgment differs`);
		for (const f of privateTokenFindings(text, {
			privacy: machinePrivacyContext(),
			forbid,
		}))
			problems.push(`${file}: ${f.problem}`);
		console.log(
			`JUDGED|${file}|domain=${j.domain} icon=${j.icon} icon2=${j.icon2} includes=${j.includes} clipboard=${j.clipboard} keychain=${j.keychain} findings=${j.findings.join("; ") || "none"}`,
		);
	}
	for (const p of problems) console.error(`FAIL|guest-isolation|${p}`);
	if (problems.length > 0) process.exit(1);
	console.log(`RAN|guest-isolation|records=${files.length} findings=0`);
}

if (import.meta.main) {
	const forbid = forbidFromArgs();
	if (process.argv.includes("--run")) runOne(forbid);
	else check(forbid);
}
