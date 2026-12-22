// The upgrade run in a disposable clone of the guest baseline
// (`_docs/16-rebuild.md` → Upgrade runs in the guest): place the populated
// fixture home, install the pinned 1.313 release, run it until a pane reaches
// its prompt, quit it, put the signed candidate in place over
// /Applications/YEN.app with `ditto`, and run that the same way. The record is
// `rebuild/guest/upgrade/up-install.json`.
//
// Usage:
//   bun scripts/rebuild/103-guest-upgrade.ts --run
//     --ssh <target> --work <scratch dir> --forbid <user>,<host> --tar <candidate tar> [--baseline yen-ref-base]
//   bun scripts/rebuild/103-guest-upgrade.ts --check
//
// --check judges the committed record offline (`lib/guest-upgrade.ts`) and
// fails when there is none or it names another candidate than the signed one.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, machinePrivacyContext } from "../lib/rebuild-data";
import { forbidFromArgs, privateTokenFindings } from "./17-guest-evaluation";
import { DEFAULT_BASELINE } from "./19-guest-baseline";
import {
	type Context,
	cloneName,
	executeIn,
	install,
	parseParams,
	preflight,
	push,
	pushFixture,
	step,
} from "./28-guest-run";
import { waitIdle } from "./39-guest-survival";
import { writeChecked } from "./lib/checked-write";
import { builtFromTar, checkBuiltInstall } from "./lib/guest-built";
import { requireSafe } from "./lib/guest-remote";
import { identifyScript, sessionsScript, toolsScript } from "./lib/guest-run";
import {
	DWELL_SECONDS,
	dwellScript,
	launchAppScript,
	replaceScript,
	stageCandidateScript,
	stageReleaseScript,
	survivalToolsScript,
} from "./lib/guest-survival";
import { type Pins, readPins } from "./lib/guest-survival-check";
import {
	crashCountScript,
	type LaunchFacts,
	launchFacts,
	markerOf,
	promptWaitScript,
	quitAppScript,
	showConfigScript,
	TRANSITION_METHOD,
	UPGRADE_KIND,
	type UpgradeRecord,
	upgradeFindings,
	upHomeScript,
} from "./lib/guest-upgrade";
import { argValue, checkWorkDir, REPO_ROOT } from "./lib/host";

const RUN = "up-install";
const RECORD = `rebuild/guest/upgrade/${RUN}.json`;

type Go = (
	name: string,
	script: string,
	timeout?: number,
) => Map<string, string>;

/** Install the release, keep a copy of it, and unpack the candidate beside it. */
function stage(
	go: Go,
	ctx: Context,
	built: ReturnType<typeof builtFromTar>,
	pins: Pins,
): void {
	install(ctx);
	const release = go("sv-stage-release", stageReleaseScript());
	if (release.get("executable_sha256") !== pins.release.executable_sha256)
		throw new Error("the installed release is not the pinned executable");
	push(ctx.target, ctx.clone, built.archive, "app.tgz");
	const candidate = go(
		"sv-stage-candidate",
		stageCandidateScript(built.record.archive_sha256),
	);
	checkBuiltInstall(candidate, built.record);
	if (candidate.get("executable_sha256") !== pins.candidate.executable_sha256)
		throw new Error("the staged candidate is not the pinned executable");
}

/** Launch the installed app, wait for a new pane's prompt, let it run, and quit it. */
function launch(
	go: Go,
	index: number,
	build: string,
	before: number,
): LaunchFacts {
	const started = go(`sv-launch-${index}`, launchAppScript(index), 120);
	const prompt = go(
		`up-prompt-${build}`,
		promptWaitScript(build, before + 1),
		180,
	);
	go(`sv-dwell-${build}`, dwellScript(build), DWELL_SECONDS + 60);
	const quit = go(`up-quit-${build}`, quitAppScript(build), 200);
	return launchFacts(started, prompt, quit, before);
}

function guestPart(
	ctx: Context,
	built: ReturnType<typeof builtFromTar>,
	pins: Pins,
): { user: string; host: string; record: UpgradeRecord } {
	const go: Go = (name, script, timeout = 900) =>
		step(ctx.steps, ctx.target, ctx.clone, name, script, timeout);
	const id = go("identify", identifyScript());
	go("tools", toolsScript());
	go("sv-tools", survivalToolsScript());
	pushFixture(ctx);
	go("up-home", upHomeScript());
	stage(go, ctx, built, pins);
	go("sessions", sessionsScript(false));
	const crashes = (label: string) =>
		Number(
			markerOf(
				go(`up-crash-${label}`, crashCountScript(label)),
				"crash_records",
			),
		);
	const before = crashes("before");
	const release = launch(go, 1, "release", 0);
	const replaced = go("sv-replace-candidate", replaceScript("candidate"));
	const candidate = launch(go, 2, "candidate", release.prompts_after);
	const config = go("up-show-config", showConfigScript());
	return {
		user: id.get("user") ?? "",
		host: id.get("host") ?? "",
		record: {
			kind: UPGRADE_KIND,
			home: "current",
			transition: { ...TRANSITION_METHOD },
			pins,
			launches: { release, candidate },
			installed: {
				codesign: markerOf(replaced, "codesign"),
				exe_sha256: markerOf(replaced, "installed_exe_sha256"),
			},
			show_config_exit: markerOf(config, "show_config_exit"),
			crash_records: { before, after: crashes("after") },
		},
	};
}

function runUpgrade(forbid: string[]): void {
	const target = argValue("--ssh") ?? "";
	const baseline = argValue("--baseline") ?? DEFAULT_BASELINE;
	const clone = cloneName(RUN);
	requireSafe(target, baseline);
	requireSafe(target, clone);
	const work = checkWorkDir(argValue("--work"));
	const scratch = join(work, RUN);
	mkdirSync(scratch, { recursive: true });
	const tar = argValue("--tar");
	if (!tar) throw new Error("--run needs --tar <candidate tar>");
	const built = builtFromTar(REPO_ROOT, tar, join(scratch, "built"));
	const pins = readPins(REPO_ROOT);
	const params = parseParams(
		(flag) =>
			({ "--run-id": RUN, "--fixture": "current", "--sessions": "off" })[flag],
		[],
	);
	const waited = waitIdle(target);
	const hostBefore = preflight(target, baseline, clone);
	const { result, boot, after, steps } = executeIn(
		target,
		baseline,
		clone,
		RUN,
		(s) => guestPart({ target, clone, params, work, steps: s }, built, pins),
	);
	const record = canonicalJson({
		...result.record,
		boot,
		cleanup: after,
		evidence: "executed",
		generator: "scripts/rebuild/103-guest-upgrade.ts --run",
		host_before: hostBefore,
		idle_wait_seconds: waited,
		steps,
	});
	const problems = privateTokenFindings(record, {
		privacy: machinePrivacyContext(),
		forbid: [...forbid, result.user, result.host].filter(Boolean),
	});
	if (problems.length > 0) {
		writeFileSync(join(scratch, "rejected.json"), record);
		throw new Error(
			`record privacy findings: ${problems.map((f) => f.problem).join(", ")}`,
		);
	}
	writeChecked(RECORD, record);
	console.log(`RAN|guest-upgrade|run=${RUN} deleted=${after.deleted}`);
}

function check(): void {
	const path = join(REPO_ROOT, RECORD);
	const record = existsSync(path)
		? (JSON.parse(readFileSync(path, "utf8")) as UpgradeRecord)
		: null;
	const findings = upgradeFindings(record, readPins(REPO_ROOT));
	for (const f of findings) console.error(`FINDING|${f}`);
	console.log(
		`${findings.length === 0 ? "RAN" : "FAIL"}|guest-upgrade|record=${record ? "present" : "absent"} findings=${findings.length}`,
	);
	if (findings.length > 0) process.exit(1);
}

function main(): void {
	const forbid = forbidFromArgs();
	if (process.argv.includes("--run")) {
		if (forbid.length === 0)
			throw new Error(
				"--run needs --forbid <guest-host user>,<guest-host name>",
			);
		runUpgrade(forbid);
		return;
	}
	if (!process.argv.includes("--check"))
		throw new Error("give --run or --check");
	check();
}

if (import.meta.main) main();
