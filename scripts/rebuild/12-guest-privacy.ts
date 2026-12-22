// Privacy and reliability of the candidate, in one disposable clone of the
// guest baseline (`_docs/16-rebuild.md` → Privacy and reliability in the
// guest).
//
// The run puts the candidate in place of the pinned release, samples a socket
// control, watches a launch with default preferences, one with persistent
// sessions on and one with no route to the network, restarts the app CYCLES
// times under an output load, and runs the app's remote command against a
// loopback SSH server with an unknown and a changed host key.
//
// Usage:
//   bun scripts/rebuild/12-guest-privacy.ts --run --ssh <target> --work <scratch dir>
//     --forbid <user>,<host> --tar <candidate tar> [--smoke] [--baseline yen-ref-base]
//   bun scripts/rebuild/12-guest-privacy.ts --check [--forbid <user>,<host>]
//
// `--smoke` runs two cycles and writes the record to the work folder only.
// `--check` judges the committed record offline (`lib/guest-privacy-check.ts`).

import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, machinePrivacyContext } from "../lib/rebuild-data";
import { forbidFromArgs, privateTokenFindings } from "./17-guest-evaluation";
import { DEFAULT_BASELINE } from "./19-guest-baseline";
import {
	type Context,
	cloneName,
	executeIn,
	parseParams,
	preflight,
	type Step,
	stageCandidate,
	step,
	waitIdle,
} from "./28-guest-run";
import { writeChecked } from "./lib/checked-write";
import { builtFromTar } from "./lib/guest-built";
import {
	CYCLE_IDS,
	type Cycle,
	controlScript,
	cycleOf,
	LEFT_OPEN,
	launchOf,
	launchScript,
	offlineOf,
	offlineResultScript,
	offlineStartScript,
	PRIVACY_KIND,
	planSha256,
	resetScript,
	snapshotOf,
	sshCasesScript,
	sshOf,
	sshServerScript,
	sshStopScript,
	toolsScript,
	watchOf,
} from "./lib/guest-privacy";
import {
	checkFindings,
	PRIVACY_RECORD,
	type PrivacyFacts,
	type PrivacyRecord,
} from "./lib/guest-privacy-check";
import { identifyScript } from "./lib/guest-run";
import { replaceScript } from "./lib/guest-survival";
import { type Pins, readPins } from "./lib/guest-survival-check";
import { argValue, checkWorkDir, REPO_ROOT } from "./lib/host";

type KV = Map<string, string>;
type Run = (name: string, script: string, timeout?: number) => KV;
type Built = ReturnType<typeof builtFromTar>;

interface Raw {
	names: string[];
	staged: KV;
	facts: PrivacyFacts;
}

/** How long the host asks for the detached offline launch: the SSH connection may be away with the route. */
const OFFLINE_TRIES = 6;

function offlineLaunch(g: Run): KV {
	g("pv-offline-start", offlineStartScript());
	for (let i = 1; ; i++)
		try {
			return g("pv-launch-offline", offlineResultScript(), 300);
		} catch (error) {
			if (i === OFFLINE_TRIES) throw error;
			Bun.sleepSync(20_000);
		}
}

function factsOf(g: Run, pins: Pins, cycles: string[]): PrivacyFacts {
	const r = g("sv-replace-candidate", replaceScript("candidate"));
	if (
		r.get("installed_exe_sha256") !== pins.candidate.executable_sha256 ||
		r.get("codesign") !== "verified"
	)
		throw new Error("the replaced bundle is not the candidate");
	const c = g("pv-control", controlScript());
	const start = (id: string) => {
		const reset = g(`pv-reset-${id}`, resetScript(id));
		if (reset.get("temp_files") !== "0")
			throw new Error("the reset left temporary files");
	};
	const launch = (id: string) => g(`pv-launch-${id}`, launchScript(id), 400);
	start("default");
	const byDefault = launch("default");
	start("sessions");
	const sessions = launch("sessions");
	start("offline");
	const offline = offlineLaunch(g);
	start("cycle-01");
	const cycled = cycles.map((id): [string, Cycle] => [
		id,
		cycleOf(launch(id), CYCLE_IDS.indexOf(id) + 1),
	]);
	const ssh = g("pv-ssh", sshCasesScript(), 600);
	const snapshot = snapshotOf(sessions);
	return {
		control: { ...watchOf(c), left_after_end: Number(c.get("left_after_end")) },
		launches: {
			default: launchOf(byDefault),
			sessions: launchOf(sessions),
			offline: launchOf(offline),
		},
		cycles: Object.fromEntries(cycled),
		files: snapshot.files,
		file_control: snapshot.control,
		ssh: {
			exe_sha256: ssh.get("exe_sha256") ?? "",
			terminal: ssh.get("terminal") ?? "",
			cases: sshOf(ssh),
		},
		offline: offlineOf(offline),
	};
}

/** Every step's markers go to a log in the work folder, so a failed run can be read. */
function runner(ctx: Context): Run {
	return (name, script, timeout = 300) => {
		const log = (text: string) =>
			appendFileSync(join(ctx.work, "markers.log"), `${text}\n`);
		try {
			const kv = step(ctx.steps, ctx.target, ctx.clone, name, script, timeout);
			log(`== ${name}\n${[...kv].map(([k, v]) => `${k}=${v}`).join("\n")}`);
			return kv;
		} catch (error) {
			log(`== ${name} FAILED ${error}`);
			throw error;
		}
	};
}

function guestPart(
	ctx: Context,
	built: Built,
	pins: Pins,
	cycles: string[],
): Raw {
	const g = runner(ctx);
	const id = g("identify", identifyScript());
	const names = [id.get("user") ?? "", id.get("host") ?? ""];
	if (!names[0]) throw new Error("guest names missing");
	const staged = stageCandidate(g, ctx, built, pins);
	g("pv-tools", toolsScript());
	g("pv-ssh-server", sshServerScript());
	const facts = factsOf(g, pins, cycles);
	g("pv-ssh-stop", sshStopScript());
	return { names: names.filter(Boolean), staged, facts };
}

/** A launch's raw markers hold run-specific names; the record keeps only their parsed facts. */
const recorded = (s: Step): Step =>
	/^pv-(launch-|control$)/.test(s.name)
		? { ...s, markers: { marker: s.markers.marker ?? "" } }
		: s;

function buildRecord(
	raw: Raw,
	built: Built,
	meta: Pick<
		PrivacyRecord,
		"boot" | "cleanup" | "host_before" | "idle_wait_seconds"
	> & { steps: Step[] },
): PrivacyRecord {
	const c = raw.staged;
	return {
		...meta,
		id: "privacy",
		kind: PRIVACY_KIND,
		evidence: "executed",
		finished: true,
		generator: "scripts/rebuild/12-guest-privacy.ts --run",
		plan_sha256: planSha256(),
		candidate: {
			archive_sha256: built.record.archive_sha256,
			codesign: c.get("codesign") ?? "",
			commit: built.record.candidate?.commit ?? "",
			executable_sha256: c.get("executable_sha256") ?? "",
			gatekeeper: c.get("gatekeeper") ?? "",
			manifest_sha256: built.record.candidate?.manifest_sha256 ?? "",
			signature: c.get("signature") ?? "",
			tar_sha256: built.record.candidate?.tar_sha256 ?? "",
		},
		steps: meta.steps.map(recorded),
		...raw.facts,
		left_open: LEFT_OPEN,
	};
}

function runPrivacy(forbid: string[]): void {
	const smoke = process.argv.includes("--smoke");
	const name = smoke ? "privacy-smoke" : "privacy";
	const cycles = smoke ? CYCLE_IDS.slice(0, 2) : CYCLE_IDS;
	const target = argValue("--ssh") ?? "";
	const baseline = argValue("--baseline") ?? DEFAULT_BASELINE;
	const clone = cloneName(name);
	const scratch = join(checkWorkDir(argValue("--work")), name);
	mkdirSync(scratch, { recursive: true });
	const tar = argValue("--tar");
	if (!tar) throw new Error("--run needs --tar <candidate tar>");
	const built = builtFromTar(REPO_ROOT, tar, join(scratch, "built"));
	const pins = readPins(REPO_ROOT);
	const params = parseParams(
		(flag) =>
			({ "--run-id": name, "--fixture": "fresh", "--sessions": "off" })[flag],
		[],
	);
	const waited = waitIdle(target);
	const hostBefore = preflight(target, baseline, clone);
	const { result, boot, after, steps } = executeIn(
		target,
		baseline,
		clone,
		name,
		(s) =>
			guestPart(
				{ target, clone, params, work: scratch, steps: s },
				built,
				pins,
				cycles,
			),
	);
	const record = buildRecord(result, built, {
		boot,
		cleanup: after,
		host_before: hostBefore,
		idle_wait_seconds: waited,
		steps,
	});
	const text = canonicalJson(record);
	const findings = privateTokenFindings(text, {
		privacy: machinePrivacyContext(),
		forbid: [...forbid, ...result.names],
	});
	if (findings.length > 0) {
		writeFileSync(join(scratch, "rejected.json"), text);
		throw new Error(
			`record privacy findings: ${findings.map((f) => f.problem).join(", ")}`,
		);
	}
	if (smoke) writeFileSync(join(scratch, `${name}.json`), text);
	else writeChecked(PRIVACY_RECORD, text);
	console.log(
		`RAN|guest-privacy|run=${name} launches=${Object.keys(record.launches).length} cycles=${cycles.length} deleted=${after.deleted}`,
	);
}

/** What the check prints for the tree under `root`, and its exit status: any finding fails it. */
export function checkReport(
	root: string,
	forbid: string[],
): { status: number; errors: string[]; receipt: string } {
	const { findings, record: r } = checkFindings(root, forbid);
	const count = (held: object | undefined) => Object.keys(held ?? {}).length;
	const counts = `records=${r ? 1 : 0} launches=${count(r?.launches)} cycles=${count(r?.cycles)} files=${count(r?.files)} ssh=${count(r?.ssh?.cases)}`;
	return {
		status: findings.length > 0 ? 1 : 0,
		errors: findings.map((f) => `FAIL ${f}`),
		receipt: `${findings.length > 0 ? "FAIL" : "RAN"}|guest-privacy|${counts} findings=${findings.length}`,
	};
}

function check(forbid: string[]): void {
	const report = checkReport(REPO_ROOT, forbid);
	for (const line of report.errors) console.error(line);
	if (report.status !== 0) {
		console.error(report.receipt);
		process.exit(report.status);
	}
	console.log(report.receipt);
}

function main(): void {
	const forbid = forbidFromArgs();
	if (!process.argv.includes("--run")) {
		check(forbid);
		return;
	}
	if (forbid.length === 0)
		throw new Error("--run needs --forbid <guest-host user>,<guest-host name>");
	runPrivacy(forbid);
}

if (import.meta.main) main();
