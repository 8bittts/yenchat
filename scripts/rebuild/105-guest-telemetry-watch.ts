// The one-hour telemetry watch of the candidate in a disposable guest clone
// (`_docs/16-rebuild.md` → Privacy and reliability in the guest), modeled on
// 104-guest-pane-contracts.ts: one clone of the guest baseline per run and a
// verify copy (com.yenchat.yenverify) made on the host by
// 18-make-verify-copy.sh pushed into it. The guest steps are
// `lib/guest-telemetry-watch.ts`; the record goes to
// `rebuild/guest/telemetry-watch/<run>.json`. Without `--run`, the generator
// writes EPV-no-account-no-telemetry and EPV-discovery-on-request
// (`WATCH_JUDGES`). The first passes only when both of its facts hold in
// `tw-candidate` and both records stand; the control stands only when it fails
// the hour by its length and its stand-in counted a run. The second waits for a
// person and records the observed half. A failing fact keeps a row pending,
// because a fail goes to the lead before it reaches a row.
//
// Usage:
//   bun scripts/rebuild/105-guest-telemetry-watch.ts --run <tw-run> --ssh <target>
//     --work <scratch dir> --forbid <user>,<host> --verify <YENVerify.app>
//   bun scripts/rebuild/105-guest-telemetry-watch.ts            # write the judged EPV row
//   bun scripts/rebuild/105-guest-telemetry-watch.ts --check    # judge the records offline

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
import { signedCommit } from "./104-guest-pane-contracts";
import { writeChecked } from "./lib/checked-write";
import { requireSafe } from "./lib/guest-remote";
import { identifyScript } from "./lib/guest-run";
import { EPV_FILE } from "./lib/guest-sessions-epv";
import {
	type EssJudge,
	judgedText,
	type ScfRow,
} from "./lib/guest-sessions-ess";
import {
	judgeWatch,
	readingsOf,
	TW_RECORDS,
	TW_RUNS,
	type WatchRecord,
	watchFindings,
	watchSteps,
} from "./lib/guest-telemetry-watch";
import { argValue, checkWorkDir, REPO_ROOT } from "./lib/host";

const AWAITS =
	"coded and tested in the desk slice; waits for its first guest run";

export const WATCH_JUDGES: Record<string, EssJudge> = {
	"EPV-no-account-no-telemetry": {
		by: [
			{ run: "tw-candidate", facts: ["watch-hour", "no-telemetry"] },
			{ run: "tw-control", facts: [] },
		],
	},
	"EPV-discovery-on-request": {
		by: [
			{ run: "tw-candidate", facts: ["watch-hour", "no-discovery"] },
			{ run: "tw-control", facts: [] },
		],
		waits: {
			for: "a person",
			reason:
				"The watch never opens Hosts, so the clause that opening Hosts once starts at most one run per refresh is unobserved. The control's pane runs the stand-in through YEN_TAILSCALE_BIN, which proves that the stand-in counts and that the variable reached the copy's environment, but not that the copy's own discovery reaches it. A person closes both: open Hosts once in a copy launched as tw-launch launches it and see the run count rise by one per 30-second refresh, each run with the copy as parent.",
		},
	},
};

const recordPath = (run: string) => `${TW_RECORDS}/${run}.json`;

/** The EPV rows file with the table's row judged from the watch records. */
export function watchRowsText(
	text: string,
	records: WatchRecord[],
	commit = signedCommit(),
): string {
	const scf: ScfRow[] = records.flatMap((r) =>
		judgeWatch(r).map((f) => ({
			run: r.id,
			session: "watch",
			stage: "run",
			fact: f.fact,
			result: f.holds ? "holds" : "fails",
			cause: "none",
			observed: f.observed,
			record: recordPath(r.id),
		})),
	);
	const notStanding = new Map<string, string>();
	for (const run of Object.keys(TW_RUNS)) {
		const r = records.find((x) => x.id === run);
		if (!r) {
			notStanding.set(run, `awaits its first record: ${AWAITS}`);
			continue;
		}
		const n = watchFindings(r, commit).length;
		if (n > 0)
			notStanding.set(
				run,
				`has ${n} findings in 105-guest-telemetry-watch.ts --check`,
			);
	}
	return judgedText(text, WATCH_JUDGES, scf, notStanding);
}

/** The committed watch records. */
export function readWatchRecords(root = REPO_ROOT): WatchRecord[] {
	const dir = join(root, TW_RECORDS);
	if (!existsSync(dir)) return [];
	return readdirSync(dir)
		.filter((n) => n.endsWith(".json"))
		.sort()
		.map((n) => JSON.parse(readFileSync(join(dir, n), "utf8")) as WatchRecord);
}

/** The EPV rows file that the committed watch records give. */
export function watchRowsFor(root = REPO_ROOT): string {
	return watchRowsText(
		readFileSync(join(root, EPV_FILE), "utf8"),
		readWatchRecords(root),
		signedCommit(root),
	);
}

/** A finding when the committed EPV row differs from what the table gives. */
export function watchRowsFindingsOf(root = REPO_ROOT): string[] {
	const text = readFileSync(join(root, EPV_FILE), "utf8");
	return text === watchRowsFor(root)
		? []
		: [
				`${EPV_FILE} is stale: run bun scripts/rebuild/105-guest-telemetry-watch.ts`,
			];
}

function mustRun(argv: string[]): void {
	const [cmd, ...rest] = argv;
	const r = spawnSync(cmd as string, rest, { encoding: "utf8" });
	if (r.status !== 0)
		throw new Error(
			`${argv.join(" ")} exited ${r.status}: ${(r.stderr ?? "").slice(-400)}`,
		);
}

function runOne(forbid: string[]): void {
	const run = argValue("--run") ?? "";
	const plan = TW_RUNS[run];
	if (!plan) throw new Error(`--run ${Object.keys(TW_RUNS).join("|")}`);
	if (forbid.length === 0)
		throw new Error("--run needs --forbid <guest-host user>,<guest-host name>");
	const target = argValue("--ssh") ?? "";
	const verify = argValue("--verify") ?? "";
	if (!existsSync(join(verify, "Contents/MacOS/yenverify")))
		throw new Error(`no verify copy at ${verify}`);
	const clone = cloneName(run);
	const work = join(checkWorkDir(argValue("--work")), run);
	mkdirSync(join(work, "app"), { recursive: true });
	mustRun(["/usr/bin/ditto", verify, join(work, "app", "YENVerify.app")]);
	mustRun([
		"/usr/bin/tar",
		"-czf",
		join(work, "app.tgz"),
		"-C",
		join(work, "app"),
		".",
	]);
	const app = readFileSync(join(work, "app.tgz"));
	const sha = createHash("sha256").update(app).digest("hex");
	const commit = signedCommit();
	requireSafe(target, DEFAULT_BASELINE);
	requireSafe(target, clone);
	waitIdle(target);
	preflight(target, DEFAULT_BASELINE, clone);
	const seen: Record<string, Record<string, string>> = {};
	const ran = executeIn(target, DEFAULT_BASELINE, clone, run, (s) => {
		const id = step(s, target, clone, "identify", identifyScript());
		push(target, clone, app, "app.tgz");
		for (const st of watchSteps(sha, run)) {
			seen[st.name] = Object.fromEntries(
				step(s, target, clone, st.name, st.script, st.seconds),
			);
			writeFileSync(join(work, "seen.json"), canonicalJson(seen));
			if (st.name === "tw-tools" && seen[st.name]?.yen_before !== "absent")
				throw new Error("the clone already holds YEN state");
			if (
				st.name === "tw-app" &&
				seen[st.name]?.verify_id !== "com.yenchat.yenverify"
			)
				throw new Error("the pushed copy carries the wrong identifier");
		}
		return { user: id.get("user") ?? "", host: id.get("host") ?? "" };
	});
	const record: WatchRecord = {
		id: run,
		control: plan.control,
		copy: {
			commit: seen["tw-app"]?.verify_commit ?? "",
			version: seen["tw-app"]?.verify_version ?? "",
			exe_sha256: seen["tw-app"]?.verify_exe_sha256 ?? "",
		},
		watch: readingsOf(seen["tw-watch"] ?? {}),
		steps: seen,
	};
	const text = canonicalJson({
		...record,
		guest: {
			baseline: DEFAULT_BASELINE,
			cleanup: ran.after,
			generator: "scripts/rebuild/105-guest-telemetry-watch.ts --run",
		},
	});
	const findings = privateTokenFindings(text, {
		privacy: machinePrivacyContext(),
		forbid: [...forbid, ran.result.user, ran.result.host].filter(Boolean),
	});
	if (findings.length > 0) {
		writeFileSync(join(work, "record.json"), text);
		throw new Error(
			`record privacy findings: ${findings.map((f) => f.problem).join(", ")}`,
		);
	}
	mkdirSync(join(REPO_ROOT, TW_RECORDS), { recursive: true });
	writeChecked(recordPath(run), text);
	const facts = judgeWatch(record);
	for (const f of facts.filter((x) => !x.holds))
		console.log(`FAILS ${f.fact}: ${f.observed}`);
	console.log(
		`RAN|guest-telemetry-watch|run=${run} control=${plan.control} facts=${facts.length} holds=${facts.filter((f) => f.holds).length} findings=${watchFindings(record, commit).length} deleted=${ran.after.deleted}`,
	);
}

function check(write: boolean): void {
	if (write) writeChecked(EPV_FILE, watchRowsFor());
	const records = readWatchRecords();
	const commit = signedCommit();
	const errors = [
		...records.flatMap((r) => watchFindings(r, commit)),
		...watchRowsFindingsOf(),
	];
	for (const e of errors) console.error(`FAIL ${e}`);
	const receipt = `guest-telemetry-watch|records=${records.length} of ${Object.keys(TW_RUNS).length} rows=${Object.keys(WATCH_JUDGES).length} findings=${errors.length}`;
	if (errors.length > 0) console.error(`FAIL|${receipt}`);
	else console.log(`RAN|${receipt}`);
	process.exitCode = errors.length > 0 ? 1 : 0;
}

function main(): void {
	if (argValue("--run") !== undefined) {
		runOne(forbidFromArgs());
		return;
	}
	check(!process.argv.includes("--check"));
}

if (import.meta.main) main();
