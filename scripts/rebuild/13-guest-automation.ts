// Bash and zsh panes, the pane report, a loopback remote attach, window
// resize, repeated cycles, AppleScript, undo-close and saved windows of 1.313
// and the candidate, in disposable clones of the guest baseline
// (`_docs/16-rebuild.md` → Shells, AppleScript and cycles in the guest).
//
// One run is one clone, one app and one fixed list of steps
// (`lib/guest-auto.ts`). The `shell` runs send no Apple event. The `script`
// runs send theirs from a pane of the app, which macOS allows with no grant
// only when both sides have the same team identifier; a run that macOS blocks
// writes no record. The candidate of both families is the signed copy that the
// receipt names (`lib/signed-candidate.ts`).
//
// Usage:
//   bun scripts/rebuild/13-guest-automation.ts --run <name> --ssh <target> --work <scratch dir>
//     --forbid <user>,<host> [--tar <signed copy>] [--baseline yen-ref-base] [--repeat <n>]
//     A shell run writes `<name>-<n>.json` for its repeat n (1 to 3, default 1).
//     The `au-holders`, `au-restarts`, `au-rearm`, `au-layout` and `au-quit-wait` runs take the same arguments and write only to the scratch dir.
//   bun scripts/rebuild/13-guest-automation.ts           # write the values and rows
//   bun scripts/rebuild/13-guest-automation.ts --check   # judge the committed records offline

import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJson,
	machinePrivacyContext,
	sha256,
} from "../lib/rebuild-data";
import { readDecisions } from "../lib/rebuild-decisions";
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
	step,
} from "./28-guest-run";
import { waitIdle } from "./39-guest-survival";
import { writeChecked } from "./lib/checked-write";
import {
	AUTO_RUNS,
	type GuestStep,
	recordName,
	STEPS,
	stepsDigest,
} from "./lib/guest-auto";
import {
	AUTO_DIR,
	AUTO_KIND,
	AUTO_ROWS,
	type AutoRecord,
	autoRows,
	CAUSES,
	checkAuto,
	factsOf,
	keptBy,
	readAuto,
	readAutoRows,
	recorded,
	refreshed,
	type Seen,
	stopReason,
	valuesOf,
} from "./lib/guest-auto-check";
import { builtFromTar, checkBuiltInstall } from "./lib/guest-built";
import {
	GRAPHS,
	HOLDER_RUNS,
	HOLDER_STEPS,
	holderStop,
	holdersDigest,
	TRACES,
} from "./lib/guest-holders";
import { graphsOf, holdings, windowsSeen } from "./lib/guest-holders-read";
import { LAYOUT_RUNS, LAYOUT_STEPS, layoutDigest } from "./lib/guest-layout";
import {
	QUIT_WAIT_RUNS,
	QUIT_WAIT_STEPS,
	quitWaitDigest,
	quitWaitShows,
	SAMPLES,
} from "./lib/guest-quit-wait";
import { LIMACTL, requireSafe, sshBytes } from "./lib/guest-remote";
import {
	controlAfter,
	DIAGNOSTIC_RESTARTS,
	NOHOOK_RUNS,
	NOHOOK_STEPS,
	nohookDigest,
	REARM_RUNS,
	REARM_STEPS,
	RESTART_RUNS,
	RESTART_STEPS,
	rearmDigest,
	restartsDigest,
	ZLOGS,
} from "./lib/guest-restarts";
import { identifyScript, RUN_DIR } from "./lib/guest-run";
import {
	type AppKind,
	replaceScript,
	stageCandidateScript,
	stageReleaseScript,
	survivalToolsScript,
} from "./lib/guest-survival";
import { expectedExe, type Pins, readPins } from "./lib/guest-survival-check";
import { argValue, checkWorkDir, REPO_ROOT } from "./lib/host";

type Built = ReturnType<typeof builtFromTar>;

/** Run one step; its markers also go to a log in the work folder, so a failed run can be read. */
function guestStep(
	ctx: Context,
	name: string,
	script: string,
	seconds = 300,
): Map<string, string> {
	const log = (text: string) =>
		appendFileSync(join(ctx.work, "markers.log"), `${text}\n`);
	try {
		const kv = step(ctx.steps, ctx.target, ctx.clone, name, script, seconds);
		log(`== ${name}\n${[...kv].map(([k, v]) => `${k}=${v}`).join("\n")}`);
		return kv;
	} catch (error) {
		const why = error instanceof Error ? error.message : String(error);
		log(`== ${name} FAILED ${why}`);
		// The shared runner names the last finished step, so the error names this one.
		throw new Error(`in ${name}: ${why}`);
	}
}

/** Install the pinned release and, for a candidate run, put the candidate in its place. */
function putInPlace(
	ctx: Context,
	app: AppKind,
	built: Built | null,
	pins: Pins,
): void {
	install(ctx);
	const g = (name: string, script: string) => guestStep(ctx, name, script);
	const release = g("sv-stage-release", stageReleaseScript());
	if (release.get("executable_sha256") !== pins.release.executable_sha256)
		throw new Error("the installed release is not the pinned executable");
	if (built) {
		push(ctx.target, ctx.clone, built.archive, "app.tgz");
		checkBuiltInstall(
			g(
				"sv-stage-candidate",
				stageCandidateScript(built.record.archive_sha256),
			),
			built.record,
		);
	}
	const r = g(`sv-replace-${app}`, replaceScript(app));
	if (
		r.get("installed_exe_sha256") !== expectedExe(pins, app) ||
		r.get("codesign") !== "verified"
	)
		throw new Error(`the installed bundle is not the ${app}`);
}

/** What a step's markers say about going on: null, or why the run ends here. */
type Stop = (name: string, kv: Map<string, string>) => string | null;

function guestPart(
	ctx: Context,
	app: AppKind,
	list: GuestStep[],
	built: Built | null,
	pins: Pins,
	ended: Stop = () => null,
): { names: string[]; seen: Seen; stopped: string | null } {
	const id = guestStep(ctx, "identify", identifyScript());
	const names = [id.get("user") ?? "", id.get("host") ?? ""].filter(Boolean);
	if (names.length !== 2) throw new Error("guest names missing");
	guestStep(ctx, "sv-tools", survivalToolsScript());
	putInPlace(ctx, app, built, pins);
	const seen: Seen = {};
	for (const s of list) {
		const kv = guestStep(ctx, s.name, s.script, s.seconds);
		const stop = stopReason(s.name, kv);
		if (stop) throw new Error(stop);
		seen[s.name] = Object.fromEntries(
			[...kv].filter(([k]) => k !== "marker").map(([k, v]) => [k, recorded(v)]),
		);
		const stopped = ended(s.name, kv);
		if (stopped) return { names, seen, stopped };
	}
	return { names, seen, stopped: null };
}

/** The clone, the archive and the host's state for one run, and the run itself. */
function inClone<T>(
	name: string,
	app: AppKind,
	part: (ctx: Context, built: Built | null, pins: Pins) => T,
) {
	const target = argValue("--ssh") ?? "";
	const baseline = argValue("--baseline") ?? DEFAULT_BASELINE;
	const clone = cloneName(name);
	requireSafe(target, baseline);
	requireSafe(target, clone);
	const scratch = join(checkWorkDir(argValue("--work")), name);
	mkdirSync(scratch, { recursive: true });
	const pins = readPins(REPO_ROOT);
	const tar = argValue("--tar");
	if (app === "candidate" && !tar)
		throw new Error(`${name} needs --tar <signed copy>`);
	const built =
		app === "candidate" && tar
			? builtFromTar(REPO_ROOT, tar, join(scratch, "built"))
			: null;
	const params = parseParams(
		(flag) =>
			({ "--run-id": name, "--fixture": "fresh", "--sessions": "on" })[flag],
		[],
	);
	const waited = waitIdle(target);
	const hostBefore = preflight(target, baseline, clone);
	const ran = executeIn(target, baseline, clone, name, (s) =>
		part({ target, clone, params, work: scratch, steps: s }, built, pins),
	);
	return {
		...ran,
		scratch,
		waited,
		hostBefore,
		apps: {
			release: { ...pins.release },
			candidate: built && { ...pins.candidate },
		},
	};
}

/** Write a record's text, or keep it in scratch when it holds a private token. */
function writePrivate(
	text: string,
	scratch: string,
	forbid: string[],
	write: () => void,
): void {
	const findings = privateTokenFindings(text, {
		privacy: machinePrivacyContext(),
		forbid,
	});
	if (findings.length > 0) {
		writeFileSync(join(scratch, "rejected.json"), text);
		throw new Error(
			`record privacy findings: ${findings.map((x) => x.problem).join(", ")}`,
		);
	}
	write();
}

/** Copy one file of the clone to scratch and compare it with the digest the guest printed. */
function pull(ctx: Context, name: string, digest: string | undefined): Buffer {
	const r = sshBytes(
		ctx.target,
		`${LIMACTL} shell --workdir / ${ctx.clone} /bin/cat ${RUN_DIR}/${name}`,
		undefined,
		900,
	);
	if (r.status !== 0 || sha256(r.stdout) !== digest)
		throw new Error(`${name} did not arrive whole`);
	writeFileSync(join(ctx.work, name), r.stdout);
	return r.stdout;
}

/**
 * Which object keeps a closed pane. The graphs and the record stay in scratch:
 * this run answers a question and is no part of the judged set.
 */
function runHolders(name: string, forbid: string[]): void {
	const app = HOLDER_RUNS[name] as AppKind;
	const { result, after, steps, scratch, apps } = inClone(
		name,
		app,
		(ctx, built, pins) => {
			const r = guestPart(ctx, app, HOLDER_STEPS, built, pins, holderStop);
			const read = r.seen["au-holders-read"];
			if (!read) return { ...r, traces: "" };
			const traces = pull(ctx, TRACES, read.traces_sha256).toString("utf8");
			pull(ctx, GRAPHS, read.graphs_sha256);
			return { ...r, traces };
		},
	);
	writeFileSync(join(scratch, "seen.json"), canonicalJson(result.seen));
	const graphs = graphsOf(result.traces);
	const held = holdings(graphs, result.seen["au-holders"] ?? {});
	const text = canonicalJson({
		id: name,
		kind: "guest-holders",
		evidence: "executed",
		steps_sha256: holdersDigest(),
		apps,
		cleanup: after,
		steps: steps.map((s) => `${s.name} ${s.seconds}`),
		stopped: result.stopped,
		windows_seen: windowsSeen(graphs),
		holdings: held,
		seen: result.seen,
	});
	const file = join(scratch, `${name}.json`);
	writePrivate(text, scratch, [...forbid, ...result.names], () =>
		writeFileSync(file, text),
	);
	for (const h of held)
		console.log(
			`${h.graph}: ${h.result}, panes ${h.panes}, surfaces ${h.surfaces}, kept terminals ${h.kept.join(" and ")}`,
		);
	console.log(
		`RAN|guest-holders|run=${name} stopped=${result.stopped ?? "no"} graphs=${graphs.length} windows_seen=${windowsSeen(graphs)} deleted=${after.deleted}`,
	);
	if (result.stopped) process.exitCode = 1;
}

/**
 * Why a session ends after a restart: more restarts than a judged run, with the
 * zmx logs after each. Everything stays in scratch: the logs hold working
 * directories and environment values, and this run is no part of the judged set.
 */
function runRestarts(name: string, forbid: string[]): void {
	const rearm = name in REARM_RUNS;
	const nohook = name in NOHOOK_RUNS;
	const app = (REARM_RUNS[name] ??
		NOHOOK_RUNS[name] ??
		RESTART_RUNS[name]) as AppKind;
	const list = rearm ? REARM_STEPS : nohook ? NOHOOK_STEPS : RESTART_STEPS;
	const { result, after, steps, scratch, apps, hostBefore, waited } = inClone(
		name,
		app,
		(ctx, built, pins) => {
			const r = guestPart(ctx, app, list, built, pins);
			const read = r.seen["au-restarts-read"];
			if (read) pull(ctx, ZLOGS, read.zlogs_sha256);
			return r;
		},
	);
	const kept = DIAGNOSTIC_RESTARTS.map((_, i) => keptBy(result.seen, i + 1));
	const control = DIAGNOSTIC_RESTARTS.map((_, i) =>
		controlAfter(result.seen, i + 1),
	);
	const text = canonicalJson({
		id: name,
		kind: rearm ? "guest-rearm" : nohook ? "guest-nohook" : "guest-restarts",
		evidence: "executed",
		steps_sha256: rearm
			? rearmDigest()
			: nohook
				? nohookDigest()
				: restartsDigest(),
		apps,
		cleanup: after,
		host_before: hostBefore,
		idle_wait_seconds: waited,
		steps: steps.map((s) => `${s.name} ${s.seconds}`),
		kept,
		control,
		seen: result.seen,
	});
	writePrivate(text, scratch, [...forbid, ...result.names], () =>
		writeFileSync(join(scratch, `${name}.json`), text),
	);
	const ends = DIAGNOSTIC_RESTARTS.map(
		(_, i) => result.seen[`au-end-${i + 2}`]?.ended_by ?? "none",
	);
	console.log(
		`RAN|guest-restarts|run=${name} restarts=${kept.length} kept=${kept.join(",")} of=4 control=${control.join(",")} ends=${ends.join(",")} deleted=${after.deleted}`,
	);
}

/** The windows of one look as `[name*](labels) ...`, one window per `+`; a pane the run did not open is `other`. */
function layoutOf(
	kv: Record<string, string>,
	key: string,
	ids: Map<string, string>,
): string {
	const rows = Object.entries(kv)
		.filter(([k]) => k.startsWith(`${key}_`) && k !== `${key}_count`)
		.sort(([a], [b]) => Number(a.split("_")[1]) - Number(b.split("_")[1]))
		.map(([, v]) => v.split("|"));
	const windows = new Map<string, string[]>();
	for (const [w = "", , name = "", selected = "", panes = ""] of rows) {
		const labels = panes
			.trim()
			.split(" ")
			.map((x) => ids.get(x) ?? "other")
			.join(" ");
		const tab = `${name || "-"}${selected === "true" ? "*" : ""}(${labels})`;
		windows.set(w, [...(windows.get(w) ?? []), tab]);
	}
	return [...windows.values()].map((t) => t.join(" ")).join(" + ");
}

/** Which tab a restored window selects, after a layout made with new window and new tab and no undo. Scratch only. */
function runLayout(name: string, forbid: string[]): void {
	const app = LAYOUT_RUNS[name] as AppKind;
	const { result, after, steps, scratch, apps, hostBefore, waited } = inClone(
		name,
		app,
		(ctx, built, pins) => guestPart(ctx, app, LAYOUT_STEPS, built, pins),
	);
	const made = result.seen["au-result-layout"] ?? {};
	const ids = new Map(
		Object.entries(made)
			.filter(([k]) => k.startsWith("id_"))
			.map(([k, v]) => [v, k.slice(3)]),
	);
	const saved = layoutOf(made, "saved", ids);
	const restored = layoutOf(result.seen["au-result-lprobe"] ?? {}, "seen", ids);
	const text = canonicalJson({
		id: name,
		kind: "guest-layout",
		evidence: "executed",
		steps_sha256: layoutDigest(),
		apps,
		cleanup: after,
		host_before: hostBefore,
		idle_wait_seconds: waited,
		steps: steps.map((s) => `${s.name} ${s.seconds}`),
		saved,
		restored,
		seen: result.seen,
	});
	writePrivate(text, scratch, [...forbid, ...result.names], () =>
		writeFileSync(join(scratch, `${name}.json`), text),
	);
	console.log(`SAVED ${saved}`);
	console.log(`RESTORED ${restored}`);
	console.log(
		`RAN|guest-layout|run=${name} quit=${made.app_after_quit ?? "none"} end=${result.seen["au-end-2"]?.ended_by ?? "none"} deleted=${after.deleted}`,
	);
}

/**
 * What the app does while the quit after the cycles waits: looks, window lists
 * and samples. The samples and the record stay in scratch: this run answers a
 * question and is no part of the judged set.
 */
function runQuitWait(name: string, forbid: string[]): void {
	const app = QUIT_WAIT_RUNS[name] as AppKind;
	const { result, after, steps, scratch, apps, hostBefore, waited } = inClone(
		name,
		app,
		(ctx, built, pins) => {
			const r = guestPart(ctx, app, QUIT_WAIT_STEPS, built, pins);
			const read = r.seen["au-quit-wait-read"];
			if (read) pull(ctx, SAMPLES, read.samples_sha256);
			return r;
		},
	);
	writeFileSync(join(scratch, "seen.json"), canonicalJson(result.seen));
	const shows = quitWaitShows(result.seen);
	const text = canonicalJson({
		id: name,
		kind: "guest-quit-wait",
		evidence: "executed",
		steps_sha256: quitWaitDigest(),
		apps,
		cleanup: after,
		host_before: hostBefore,
		idle_wait_seconds: waited,
		steps: steps.map((s) => `${s.name} ${s.seconds}`),
		shows,
		seen: result.seen,
	});
	writePrivate(text, scratch, [...forbid, ...result.names], () =>
		writeFileSync(join(scratch, `${name}.json`), text),
	);
	console.log(
		`RAN|guest-quit-wait|run=${name} held_first=${shows.held_first} ended_by=${shows.ended_by} snaps=${shows.snaps} samples=${shows.samples_ok} ok ${shows.samples_failed} failed windows=${shows.windows_ok} ok ${shows.windows_failed} failed deleted=${after.deleted}`,
	);
}

function runAuto(name: string, forbid: string[]): void {
	const run = AUTO_RUNS[name] as (typeof AUTO_RUNS)[string];
	const file = recordName(name, Number(argValue("--repeat") ?? "1"));
	const { result, boot, after, steps, scratch, waited, hostBefore, apps } =
		inClone(name, run.app, (ctx, built, pins) =>
			guestPart(ctx, run.app, STEPS[run.family], built, pins),
		);
	// Kept in scratch first, so a value that cannot be read loses no observation.
	writeFileSync(join(scratch, "seen.json"), canonicalJson(result.seen));
	const values = valuesOf(run.family, result.seen);
	const record: AutoRecord = {
		id: name,
		kind: AUTO_KIND,
		evidence: "executed",
		finished: true,
		generator: "scripts/rebuild/13-guest-automation.ts --run",
		steps_sha256: stepsDigest(run.family),
		apps,
		boot,
		cleanup: after,
		host_before: hostBefore,
		idle_wait_seconds: waited,
		steps: steps.map((s) => `${s.name} ${s.seconds}`),
		seen: result.seen,
		values,
	};
	const text = canonicalJson(record);
	writePrivate(text, scratch, [...forbid, ...result.names], () =>
		writeChecked(`${AUTO_DIR}/${file}.json`, text),
	);
	const facts = factsOf(run.family, values);
	for (const x of facts.filter((y) => !y.holds || !y.control_fails))
		console.log(
			`FAILS ${x.value}: ${x.got}, not ${x.want}; control ${x.control_got}`,
		);
	console.log(
		`RAN|guest-automation|run=${name} record=${file} facts=${facts.length} holds=${facts.filter((x) => x.holds).length} controls_failed=${facts.filter((x) => x.control_fails).length} deleted=${after.deleted}`,
	);
}

/** Judge the committed records offline; without `--check`, read their values again and write the rows first. */
function check(forbid: string[], write: boolean): void {
	if (write) {
		const files = readAuto(REPO_ROOT).map(refreshed);
		for (const f of files) writeChecked(f.path, f.text);
		writeChecked(
			AUTO_ROWS,
			autoRows(
				files,
				CAUSES,
				readAutoRows(REPO_ROOT),
				readDecisions(REPO_ROOT),
			),
		);
	}
	const report = checkAuto(REPO_ROOT, forbid);
	for (const line of report.kept) console.log(line);
	for (const line of report.errors) console.error(line);
	if (report.status === 0) console.log(report.receipt);
	else console.error(report.receipt);
	process.exitCode = report.status;
}

function main(): void {
	const forbid = forbidFromArgs();
	const name = argValue("--run");
	if (name === undefined) {
		check(forbid, !process.argv.includes("--check"));
		return;
	}
	if (forbid.length === 0)
		throw new Error("--run needs --forbid <guest-host user>,<guest-host name>");
	if (name in HOLDER_RUNS) runHolders(name, forbid);
	else if (name in RESTART_RUNS || name in REARM_RUNS || name in NOHOOK_RUNS)
		runRestarts(name, forbid);
	else if (name in LAYOUT_RUNS) runLayout(name, forbid);
	else if (name in QUIT_WAIT_RUNS) runQuitWait(name, forbid);
	else if (name in AUTO_RUNS) runAuto(name, forbid);
	else
		throw new Error(
			`--run must be one of ${[...Object.keys(AUTO_RUNS), ...Object.keys(HOLDER_RUNS), ...Object.keys(RESTART_RUNS), ...Object.keys(REARM_RUNS), ...Object.keys(NOHOOK_RUNS), ...Object.keys(LAYOUT_RUNS), ...Object.keys(QUIT_WAIT_RUNS)].join(", ")}`,
		);
}

if (import.meta.main) main();
