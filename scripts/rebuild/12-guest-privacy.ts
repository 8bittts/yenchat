// Privacy and reliability of the pinned 1.313 release and the candidate, in
// one disposable clone of the guest baseline (`_docs/16-rebuild.md` → Privacy
// and reliability in the guest).
//
// One run installs the release, stages it and the candidate as `98` does,
// then for each app in turn replaces the installed bundle in place, samples a
// socket control, watches a launch with default preferences, one with
// persistent sessions on and one with no route to the network, restarts the
// app CYCLES times under an output load, and runs the app's remote command
// against a loopback SSH server with an unknown and a changed host key.
//
// Usage:
//   bun scripts/rebuild/12-guest-privacy.ts --run --ssh <target> --work <scratch dir>
//     --forbid <user>,<host> --tar <candidate tar> [--reverse] [--smoke] [--baseline yen-ref-base]
//   bun scripts/rebuild/12-guest-privacy.ts [--check] [--forbid <user>,<host>]
//
// `--reverse` runs the candidate first and writes `privacy-reverse.json`.
// `--smoke` runs two cycles per app and writes the record to the work folder
// only. The default mode names the stated breaks and differences again from
// the tables and writes `rebuild/rows/guest-privacy.jsonl`; `--check` judges
// the committed records offline (`lib/guest-privacy-check.ts`).

import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, machinePrivacyContext } from "../lib/rebuild-data";
import { forbidFromArgs, privateTokenFindings } from "./17-guest-evaluation";
import { DEFAULT_BASELINE } from "./19-guest-baseline";
import {
	type Context,
	checkoutCli,
	cloneName,
	executeIn,
	parseParams,
	preflight,
	push,
	type Step,
	step,
} from "./28-guest-run";
import { waitIdle } from "./39-guest-survival";
import { stageBoth } from "./98-guest-cli";
import { writeChecked } from "./lib/checked-write";
import { builtFromTar } from "./lib/guest-built";
import {
	APPS,
	type App,
	CYCLE_IDS,
	type Cycle,
	controlScript,
	cycleOf,
	type DetectFacts,
	detectOf,
	type FileFact,
	LAUNCHES,
	type Launch,
	type LaunchId,
	LEFT_OPEN,
	launchOf,
	launchScript,
	type Offline,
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
	type Control,
	checkFindings,
	PRIVACY_RECORD,
	PRIVACY_REVERSE,
	PRIVACY_ROWS,
	type PrivacyRecord,
	privacyRows,
	readPrivacyRecords,
	type SshFacts,
	TABLES,
	type Tables,
	withNames,
} from "./lib/guest-privacy-check";
import { cliExtractScript, identifyScript } from "./lib/guest-run";
import { replaceScript } from "./lib/guest-survival";
import { type Pins, pinsOfBuild, readPins } from "./lib/guest-survival-check";
import { argValue, checkWorkDir, REPO_ROOT } from "./lib/host";

type KV = Map<string, string>;
type Run = (name: string, script: string, timeout?: number) => KV;

interface AppFacts {
	control: Control;
	launches: Record<LaunchId, Launch>;
	cycles: Record<string, Cycle>;
	files: FileFact[];
	file_control: FileFact | null;
	detect: DetectFacts | null;
	ssh: SshFacts;
	offline: Offline;
}

interface Raw {
	names: string[];
	release: KV;
	candidate: KV;
	apps: Record<App, AppFacts>;
}

/** How long the host asks for the detached offline launch: the SSH connection may be away with the route. */
const OFFLINE_TRIES = 6;

function offlineLaunch(g: Run, app: App): KV {
	g(`pv-offline-start-${app}`, offlineStartScript(app));
	for (let i = 1; ; i++)
		try {
			return g(`pv-launch-${app}-offline`, offlineResultScript(app), 300);
		} catch (error) {
			if (i === OFFLINE_TRIES) throw error;
			Bun.sleepSync(20_000);
		}
}

function appPart(g: Run, app: App, pins: Pins, cycles: string[]): AppFacts {
	const r = g(`sv-replace-${app}`, replaceScript(app));
	if (
		r.get("installed_exe_sha256") !== pins[app].executable_sha256 ||
		r.get("codesign") !== "verified"
	)
		throw new Error(`the replaced bundle is not the ${app}`);
	const c = g(`pv-control-${app}`, controlScript(app));
	const start = (id: string) => {
		const reset = g(`pv-reset-${app}-${id}`, resetScript(app, id));
		if (reset.get("temp_files") !== "0")
			throw new Error("the reset left temporary files");
	};
	const launch = (id: string) =>
		g(`pv-launch-${app}-${id}`, launchScript(app, id), 400);
	start("default");
	const byDefault = launch("default");
	start("sessions");
	const sessions = launch("sessions");
	start("offline");
	const offline = offlineLaunch(g, app);
	start("cycle-01");
	const cycled = cycles.map((id): [string, Cycle] => [
		id,
		cycleOf(launch(id), CYCLE_IDS.indexOf(id) + 1),
	]);
	const ssh = g(`pv-ssh-${app}`, sshCasesScript(app), 600);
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
		detect: detectOf(sessions),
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
	built: ReturnType<typeof builtFromTar>,
	pins: Pins,
	order: App[],
	cycles: string[],
): Raw {
	const g = runner(ctx);
	const id = g("identify", identifyScript());
	const names = [id.get("user") ?? "", id.get("host") ?? ""];
	if (!names[0]) throw new Error("guest names missing");
	g(
		"sv-tools",
		"set -e\nmkdir -p /Users/Shared/yen-run/sv\necho marker=sv-tools\n",
	);
	const staged = stageBoth(ctx.steps, ctx, built, pins);
	const cli = checkoutCli();
	push(ctx.target, ctx.clone, cli.archive, "cli.tgz");
	g("cli", cliExtractScript(cli.record.archive_sha256, cli.record.files));
	g("pv-tools", toolsScript());
	g("pv-ssh-server", sshServerScript());
	const apps = {} as Record<App, AppFacts>;
	for (const app of order) apps[app] = appPart(g, app, pins, cycles);
	g("pv-ssh-stop", sshStopScript());
	return { names: names.filter(Boolean), ...staged, apps };
}

/** A launch's raw markers hold run-specific names; the record keeps only their parsed facts. */
const recorded = (s: Step): Step =>
	/^pv-(launch|control)-/.test(s.name)
		? { ...s, markers: { marker: s.markers.marker ?? "" } }
		: s;

const both = <T>(pick: (app: App) => T) =>
	Object.fromEntries(APPS.map((a) => [a, pick(a)])) as Record<App, T>;

function buildRecord(
	raw: Raw,
	built: ReturnType<typeof builtFromTar>,
	pins: Pins,
	cycles: string[],
	meta: Pick<
		PrivacyRecord,
		"id" | "boot" | "cleanup" | "host_before" | "idle_wait_seconds"
	> & { steps: Step[] },
): PrivacyRecord {
	const c = raw.candidate;
	return withNames({
		...meta,
		kind: PRIVACY_KIND,
		evidence: "executed",
		finished: true,
		generator: "scripts/rebuild/12-guest-privacy.ts --run",
		plan_sha256: planSha256(),
		apps: {
			release: {
				dmg_sha256: pins.release.dmg_sha256,
				version: pins.release.version,
				executable_sha256: raw.release.get("executable_sha256") ?? "",
			},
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
		},
		steps: meta.steps.map(recorded),
		controls: both((a) => raw.apps[a].control),
		launches: Object.fromEntries(
			LAUNCHES.map((id) => [id, both((a) => raw.apps[a].launches[id])]),
		) as PrivacyRecord["launches"],
		cycles: Object.fromEntries(
			cycles.map((id) => [id, both((a) => raw.apps[a].cycles[id] as Cycle)]),
		),
		files: both((a) => raw.apps[a].files),
		file_control: both((a) => raw.apps[a].file_control),
		detect: both((a) => raw.apps[a].detect),
		ssh: both((a) => raw.apps[a].ssh),
		offline: both((a) => raw.apps[a].offline),
		left_open: LEFT_OPEN,
		breaks: [],
		differences: [],
	});
}

function runPrivacy(forbid: string[]): void {
	const smoke = process.argv.includes("--smoke");
	const reverse = process.argv.includes("--reverse");
	const name = `privacy${reverse ? "-reverse" : ""}${smoke ? "-smoke" : ""}`;
	const order: App[] = reverse ? ["candidate", "release"] : [...APPS];
	const cycles = smoke ? CYCLE_IDS.slice(0, 2) : CYCLE_IDS;
	const target = argValue("--ssh") ?? "";
	const baseline = argValue("--baseline") ?? DEFAULT_BASELINE;
	const clone = cloneName(name);
	const scratch = join(checkWorkDir(argValue("--work")), name);
	mkdirSync(scratch, { recursive: true });
	const tar = argValue("--tar");
	if (!tar) throw new Error("--run needs --tar <candidate tar>");
	const built = builtFromTar(REPO_ROOT, tar, join(scratch, "built"));
	const pins = pinsOfBuild(
		readPins(REPO_ROOT),
		built.record.candidate?.tar_sha256,
	);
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
				order,
				cycles,
			),
	);
	const record = buildRecord(result, built, pins, cycles, {
		id: name,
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
	else writeChecked(reverse ? PRIVACY_REVERSE : PRIVACY_RECORD, text);
	console.log(
		`RAN|guest-privacy|run=${name} launches=${LAUNCHES.length * 2} cycles=${cycles.length * 2} breaks=${record.breaks.length} differences=${record.differences.length} deleted=${after.deleted}`,
	);
}

/** What the check prints for the tree under `root`, and its exit status: any finding fails it. */
export function checkReport(
	root: string,
	forbid: string[],
	tables: Tables = TABLES,
): { status: number; errors: string[]; receipt: string } {
	const { findings, records, rows } = checkFindings(root, forbid, tables);
	const held = Object.values(records).filter((r) => r !== null);
	const total = (pick: (r: PrivacyRecord) => object[]) =>
		held.reduce(
			(n, r) =>
				n + pick(r).reduce<number>((m, o) => m + Object.keys(o).length, 0),
			0,
		);
	const counts = [
		`records=${held.length}`,
		`launches=${total((r) => Object.values(r.launches ?? {}))}`,
		`cycles=${total((r) => Object.values(r.cycles ?? {}))}`,
		`ssh=${total((r) => Object.values(r.ssh ?? {}).map((s) => s.cases))}`,
		`breaks=${total((r) => [r.breaks ?? []])}`,
		`differences=${total((r) => [r.differences ?? []])}`,
		`rows=${rows.split("\n").filter(Boolean).length}`,
	].join(" ");
	return findings.length > 0
		? {
				status: 1,
				errors: findings.map((f) => `FAIL ${f}`),
				receipt: `FAIL|guest-privacy|${counts} findings=${findings.length}`,
			}
		: {
				status: 0,
				errors: [],
				receipt: `RAN|guest-privacy|${counts} stale=0 findings=0`,
			};
}

function check(forbid: string[], write: boolean): void {
	if (write) {
		for (const [path, r] of Object.entries(readPrivacyRecords(REPO_ROOT)))
			if (r) writeChecked(path, canonicalJson(withNames(r)));
		writeChecked(PRIVACY_ROWS, privacyRows(readPrivacyRecords(REPO_ROOT)));
	}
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
		check(forbid, !process.argv.includes("--check"));
		return;
	}
	if (forbid.length === 0)
		throw new Error("--run needs --forbid <guest-host user>,<guest-host name>");
	runPrivacy(forbid);
}

if (import.meta.main) main();
