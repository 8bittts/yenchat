// The sessions-on run of the session directory in a disposable guest clone
// (`_docs/16-rebuild.md` → Privacy and reliability in the guest), modeled on
// 105-guest-telemetry-watch.ts: one clone of the guest baseline per run and a
// verify copy (com.yenchat.yenverify) made on the host by
// 18-make-verify-copy.sh pushed into it. The guest steps are
// `lib/guest-session-dir.ts`; the record goes to
// `rebuild/guest/session-dir/<run>.json`. Without `--run`, the generator writes
// two EPV rows (`SD_JUDGES`). EPV-session-dir-private takes its observed half
// from `sd-candidate` and the control, and waits for a person for the
// foreign-owned file. EPV-session-dir-modes needs two records: the CLI half
// from the 99 run `se-cli-contracts` (`CLI_JOINT_ROWS`) and the app half from
// `sd-candidate`; it is pending while either is absent or names another
// candidate. A failing fact keeps a row pending, because a fail goes to the
// lead before it reaches a row.
//
// Usage:
//   bun scripts/rebuild/106-guest-session-dir.ts --run <sd-run> --ssh <target>
//     --work <scratch dir> --forbid <user>,<host> --verify <YENVerify.app>
//   bun scripts/rebuild/106-guest-session-dir.ts            # write the judged EPV rows
//   bun scripts/rebuild/106-guest-session-dir.ts --check    # judge the records offline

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
import {
	judgeSessionDir,
	SD_RECORDS,
	SD_RUNS,
	type SessionDirRecord,
	sessionDirFindings,
	sessionDirSteps,
} from "./lib/guest-session-dir";
import { EPV_FILE } from "./lib/guest-sessions-epv";
import {
	type EssJudge,
	judgedInputs,
	judgedText,
	type ScfRow,
} from "./lib/guest-sessions-ess";
import { SESSIONS_DIR } from "./lib/guest-sessions-plan";
import { argValue, checkWorkDir, REPO_ROOT } from "./lib/host";

const AWAITS =
	"coded and tested in the desk slice; waits for its first guest run";
const PRIVATE = "EPV-session-dir-private";
const MODES = "EPV-session-dir-modes";
const CLI_RUN = "se-cli-contracts";

export const SD_JUDGES: Record<string, EssJudge> = {
	[PRIVATE]: {
		by: [
			{
				run: "sd-candidate",
				facts: ["repaired", "link-skipped", "nothing-added", "session-kept"],
			},
			{ run: "sd-control", facts: [] },
		],
		waits: {
			for: "a person",
			reason:
				"The foreign-owned-file clause needs a file another user owns in the directory, which takes root or a second account; both are the operator's.",
		},
	},
	[MODES]: {
		by: [
			{ run: CLI_RUN, facts: ["session-dir-modes"] },
			{ run: "se-cli-contracts-control", facts: [] },
			{ run: "sd-candidate", facts: ["app-modes"] },
			{ run: "sd-control", facts: [] },
		],
	},
};

/** The 99 session records' half: their SCF rows, the runs that do not stand, and the candidate commit the CLI record names. */
export interface SessionsHalf {
	scf: ScfRow[];
	notStanding: Map<string, string>;
	cliCommit: string | null;
}

const recordPath = (run: string) => `${SD_RECORDS}/${run}.json`;

/** The EPV rows file with the two rows judged from this run's records and the 99 session records. */
export function sessionDirRowsText(
	text: string,
	records: SessionDirRecord[],
	commit: string,
	sessions: SessionsHalf,
): string {
	const scf: ScfRow[] = [
		...sessions.scf,
		...records.flatMap((r) =>
			judgeSessionDir(r).map((f) => ({
				run: r.id,
				session: "dir",
				stage: "run",
				fact: f.fact,
				result: f.holds ? "holds" : "fails",
				cause: "none",
				observed: f.observed,
				record: recordPath(r.id),
			})),
		),
	];
	const notStanding = new Map(sessions.notStanding);
	for (const run of Object.keys(SD_RUNS)) {
		const r = records.find((x) => x.id === run);
		if (!r) {
			notStanding.set(run, `awaits its first record: ${AWAITS}`);
			continue;
		}
		const n = sessionDirFindings(r, commit).length;
		if (n > 0)
			notStanding.set(
				run,
				`has ${n} findings in 106-guest-session-dir.ts --check`,
			);
	}
	const half = judgedText(
		text,
		{ [PRIVATE]: SD_JUDGES[PRIVATE] as EssJudge },
		scf,
		notStanding,
	);
	// The modes row reads both records, so they must name one candidate.
	const paired = new Map(notStanding);
	const candidate = records.find((x) => x.id === "sd-candidate");
	if (
		candidate &&
		sessions.cliCommit !== null &&
		!paired.has("sd-candidate") &&
		!sessions.cliCommit.startsWith(candidate.copy.commit)
	)
		paired.set(
			"sd-candidate",
			`names candidate ${candidate.copy.commit}, and ${CLI_RUN} names ${sessions.cliCommit.slice(0, 7)}`,
		);
	return judgedText(
		half,
		{ [MODES]: SD_JUDGES[MODES] as EssJudge },
		scf,
		paired,
	);
}

/** The committed session-directory records. */
export function readSessionDirRecords(root = REPO_ROOT): SessionDirRecord[] {
	const dir = join(root, SD_RECORDS);
	if (!existsSync(dir)) return [];
	return readdirSync(dir)
		.filter((n) => n.endsWith(".json"))
		.sort()
		.map(
			(n) => JSON.parse(readFileSync(join(dir, n), "utf8")) as SessionDirRecord,
		);
}

/** The 99 records' half: the judged SCF rows, and the candidate commit of the CLI record. */
export function sessionsHalfOf(root = REPO_ROOT): SessionsHalf {
	const { scf, notStanding } = judgedInputs(root);
	const path = join(root, SESSIONS_DIR, `${CLI_RUN}.json`);
	const cli = existsSync(path)
		? (JSON.parse(readFileSync(path, "utf8")) as {
				apps?: { candidate?: { commit?: string } };
			})
		: null;
	return {
		scf,
		notStanding,
		cliCommit: cli ? (cli.apps?.candidate?.commit ?? "") : null,
	};
}

/** The EPV rows file that the committed records give. */
export function sessionDirRowsFor(root = REPO_ROOT): string {
	return sessionDirRowsText(
		readFileSync(join(root, EPV_FILE), "utf8"),
		readSessionDirRecords(root),
		signedCommit(root),
		sessionsHalfOf(root),
	);
}

/** A finding when the committed EPV rows differ from what the table gives. */
export function sessionDirRowsFindingsOf(root = REPO_ROOT): string[] {
	const text = readFileSync(join(root, EPV_FILE), "utf8");
	return text === sessionDirRowsFor(root)
		? []
		: [
				`${EPV_FILE} is stale: run bun scripts/rebuild/106-guest-session-dir.ts`,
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
	const plan = SD_RUNS[run];
	if (!plan) throw new Error(`--run ${Object.keys(SD_RUNS).join("|")}`);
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
		for (const st of sessionDirSteps(sha, run)) {
			seen[st.name] = Object.fromEntries(
				step(s, target, clone, st.name, st.script, st.seconds),
			);
			writeFileSync(join(work, "seen.json"), canonicalJson(seen));
			if (st.name === "sd-tools" && seen[st.name]?.yen_before !== "absent")
				throw new Error("the clone already holds YEN state");
			if (
				st.name === "sd-app" &&
				seen[st.name]?.verify_id !== "com.yenchat.yenverify"
			)
				throw new Error("the pushed copy carries the wrong identifier");
		}
		return { user: id.get("user") ?? "", host: id.get("host") ?? "" };
	});
	const record: SessionDirRecord = {
		id: run,
		control: plan.control,
		copy: {
			commit: seen["sd-app"]?.verify_commit ?? "",
			version: seen["sd-app"]?.verify_version ?? "",
			exe_sha256: seen["sd-app"]?.verify_exe_sha256 ?? "",
		},
		steps: seen,
	};
	const text = canonicalJson({
		...record,
		guest: {
			baseline: DEFAULT_BASELINE,
			cleanup: ran.after,
			generator: "scripts/rebuild/106-guest-session-dir.ts --run",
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
	mkdirSync(join(REPO_ROOT, SD_RECORDS), { recursive: true });
	writeChecked(recordPath(run), text);
	const facts = judgeSessionDir(record);
	for (const f of facts.filter((x) => !x.holds))
		console.log(`FAILS ${f.fact}: ${f.observed}`);
	console.log(
		`RAN|guest-session-dir|run=${run} control=${plan.control} facts=${facts.length} holds=${facts.filter((f) => f.holds).length} findings=${sessionDirFindings(record, commit).length} deleted=${ran.after.deleted}`,
	);
}

function check(write: boolean): void {
	if (write) writeChecked(EPV_FILE, sessionDirRowsFor());
	const records = readSessionDirRecords();
	const commit = signedCommit();
	const errors = [
		...records.flatMap((r) => sessionDirFindings(r, commit)),
		...sessionDirRowsFindingsOf(),
	];
	for (const e of errors) console.error(`FAIL ${e}`);
	const receipt = `guest-session-dir|records=${records.length} of ${Object.keys(SD_RUNS).length} rows=${Object.keys(SD_JUDGES).length} findings=${errors.length}`;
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
