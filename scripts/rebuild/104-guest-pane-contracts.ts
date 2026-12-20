// The pane contracts of the candidate in a disposable guest clone
// (`_docs/16-rebuild.md` → Session contracts and faults in the guest), modeled
// on 102-guest-runtime-capture.ts: one clone of the guest baseline per run, a
// verify copy (com.yenchat.yenverify) made on the host by
// 18-make-verify-copy.sh pushed into it, and persistent sessions off. The
// guest steps are `lib/guest-pane-contracts.ts`; the record goes to
// `rebuild/guest/pane-contracts/<run>.json`. Without `--run`, the generator
// writes the ECA rows its table names (`PANE_JUDGES`): the 9 rows that need a
// pane of a running app, version, pane-hook and resources-missing, and the
// EPV row of the token fact (`PANE_EPV_JUDGES`); the clipboard fact has no
// row. A row passes only when its fact holds in `pc-candidate` and both
// records stand; a failing fact keeps the row pending, because a fail goes to
// the lead before it reaches a row.
//
// Usage:
//   bun scripts/rebuild/104-guest-pane-contracts.ts --run <pc-run> --ssh <target>
//     --work <scratch dir> --forbid <user>,<host> --verify <YENVerify.app>
//   bun scripts/rebuild/104-guest-pane-contracts.ts            # write the judged ECA rows
//   bun scripts/rebuild/104-guest-pane-contracts.ts --check    # judge the records offline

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
import { writeChecked } from "./lib/checked-write";
import {
	checksOf,
	judgePane,
	PANE_FACTS,
	PANE_OTHER_ROWS,
	type PaneRecord,
	PC_RECORDS,
	PC_RUNS,
	paneFindings,
	paneSteps,
} from "./lib/guest-pane-contracts";
import { requireSafe } from "./lib/guest-remote";
import { identifyScript } from "./lib/guest-run";
import { ECA_FILE } from "./lib/guest-sessions-eca";
import { EPV_FILE } from "./lib/guest-sessions-epv";
import {
	type EssJudge,
	judgedText,
	type ScfRow,
} from "./lib/guest-sessions-ess";
import { argValue, checkWorkDir, REPO_ROOT } from "./lib/host";

const AWAITS =
	"coded and tested in the desk slice; waits for its first guest run";

const judgeOf = (fact: string): EssJudge => ({
	by: [
		{ run: "pc-candidate", facts: [fact] },
		{ run: "pc-control", facts: [] },
	],
});

/** Each ECA row the pane runs judge: its own fact of `pc-candidate`, with the control `pc-control`. */
export const PANE_JUDGES: Record<string, EssJudge> = Object.fromEntries(
	Object.keys(PANE_FACTS)
		.filter((fact) => !(fact in PANE_OTHER_ROWS))
		.map((fact) => [`ECA-${fact}`, judgeOf(fact)]),
);

/** Each EPV row the pane runs judge, the same way (`PANE_OTHER_ROWS`). */
export const PANE_EPV_JUDGES: Record<string, EssJudge> = Object.fromEntries(
	Object.entries(PANE_OTHER_ROWS)
		.filter((e): e is [string, string] => e[1]?.startsWith("EPV-") === true)
		.map(([fact, id]) => [id, judgeOf(fact)]),
);

/** The commit the signed candidate carries, which the pushed copy must carry too. */
export function signedCommit(root = REPO_ROOT): string {
	const signed = JSON.parse(
		readFileSync(join(root, "rebuild/build/candidate/signed.json"), "utf8"),
	) as { source: { commit: string } };
	return signed.source.commit.slice(0, 7);
}

const recordPath = (run: string) => `${PC_RECORDS}/${run}.json`;

/** The ECA rows file with each row of the table judged from the pane records. */
export function paneRowsText(
	text: string,
	records: PaneRecord[],
	commit = signedCommit(),
): string {
	return judgedRows(text, records, commit, PANE_JUDGES);
}

/** The EPV rows file with each row of the EPV table judged from the pane records. */
export function paneEpvText(
	text: string,
	records: PaneRecord[],
	commit = signedCommit(),
): string {
	return judgedRows(text, records, commit, PANE_EPV_JUDGES);
}

function judgedRows(
	text: string,
	records: PaneRecord[],
	commit: string,
	judges: Record<string, EssJudge>,
): string {
	const scf: ScfRow[] = records.flatMap((r) =>
		judgePane(r).map((f) => ({
			run: r.id,
			session: "pane",
			stage: "run",
			fact: f.fact,
			result: f.holds ? "holds" : "fails",
			cause: "none",
			observed: f.observed,
			record: recordPath(r.id),
		})),
	);
	const notStanding = new Map<string, string>();
	for (const run of Object.keys(PC_RUNS)) {
		const r = records.find((x) => x.id === run);
		if (!r) {
			notStanding.set(run, `awaits its first record: ${AWAITS}`);
			continue;
		}
		const n = paneFindings(r, commit).length;
		if (n > 0)
			notStanding.set(
				run,
				`has ${n} findings in 104-guest-pane-contracts.ts --check`,
			);
	}
	return judgedText(text, judges, scf, notStanding);
}

/** The committed pane records. */
export function readPaneRecords(root = REPO_ROOT): PaneRecord[] {
	const dir = join(root, PC_RECORDS);
	if (!existsSync(dir)) return [];
	return readdirSync(dir)
		.filter((n) => n.endsWith(".json"))
		.sort()
		.map((n) => JSON.parse(readFileSync(join(dir, n), "utf8")) as PaneRecord);
}

/** The ECA rows file that the committed pane records give. */
export function paneRowsFor(root = REPO_ROOT): string {
	return paneRowsText(
		readFileSync(join(root, ECA_FILE), "utf8"),
		readPaneRecords(root),
		signedCommit(root),
	);
}

/** The EPV rows file that the committed pane records give. */
export function paneEpvFor(root = REPO_ROOT): string {
	return paneEpvText(
		readFileSync(join(root, EPV_FILE), "utf8"),
		readPaneRecords(root),
		signedCommit(root),
	);
}

/** A finding when the committed EPV rows differ from what the table gives. */
export function paneEpvFindingsOf(root = REPO_ROOT): string[] {
	const text = readFileSync(join(root, EPV_FILE), "utf8");
	return text === paneEpvFor(root)
		? []
		: [
				`${EPV_FILE} is stale: run bun scripts/rebuild/104-guest-pane-contracts.ts`,
			];
}

/** A finding when the committed ECA rows differ from what the table gives. */
export function paneFindingsOf(root = REPO_ROOT): string[] {
	const text = readFileSync(join(root, ECA_FILE), "utf8");
	return text === paneRowsFor(root)
		? []
		: [
				`${ECA_FILE} is stale: run bun scripts/rebuild/104-guest-pane-contracts.ts`,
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
	const plan = PC_RUNS[run];
	if (!plan) throw new Error(`--run ${Object.keys(PC_RUNS).join("|")}`);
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
		for (const st of paneSteps(sha, plan.control)) {
			seen[st.name] = Object.fromEntries(
				step(s, target, clone, st.name, st.script, st.seconds),
			);
			writeFileSync(join(work, "seen.json"), canonicalJson(seen));
			if (st.name === "pc-tools" && seen[st.name]?.yen_before !== "absent")
				throw new Error("the clone already holds YEN state");
			if (
				st.name === "pc-app" &&
				seen[st.name]?.verify_id !== "com.yenchat.yenverify"
			)
				throw new Error("the pushed copy carries the wrong identifier");
		}
		return { user: id.get("user") ?? "", host: id.get("host") ?? "" };
	});
	const checks = Object.assign(
		{},
		...Object.values(seen).map(checksOf),
	) as Record<string, string>;
	const record: PaneRecord = {
		id: run,
		control: plan.control,
		copy: {
			commit: seen["pc-app"]?.verify_commit ?? "",
			version: seen["pc-app"]?.verify_version ?? "",
			exe_sha256: seen["pc-app"]?.verify_exe_sha256 ?? "",
		},
		checks,
		steps: seen,
	};
	const text = canonicalJson({
		...record,
		guest: {
			baseline: DEFAULT_BASELINE,
			cleanup: ran.after,
			generator: "scripts/rebuild/104-guest-pane-contracts.ts --run",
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
	mkdirSync(join(REPO_ROOT, PC_RECORDS), { recursive: true });
	writeChecked(recordPath(run), text);
	const facts = judgePane(record);
	for (const f of facts.filter((x) => !x.holds))
		console.log(`FAILS ${f.fact}: ${f.observed}`);
	console.log(
		`RAN|guest-pane-contracts|run=${run} control=${plan.control} facts=${facts.length} holds=${facts.filter((f) => f.holds).length} findings=${paneFindings(record, commit).length} deleted=${ran.after.deleted}`,
	);
}

/** Judge the committed records offline; without `--check`, write the judged ECA rows first. */
function check(write: boolean): void {
	if (write) {
		writeChecked(ECA_FILE, paneRowsFor());
		writeChecked(EPV_FILE, paneEpvFor());
	}
	const records = readPaneRecords();
	const commit = signedCommit();
	const errors = [
		...records.flatMap((r) => paneFindings(r, commit)),
		...paneFindingsOf(),
		...paneEpvFindingsOf(),
	];
	for (const e of errors) console.error(`FAIL ${e}`);
	const receipt = `guest-pane-contracts|records=${records.length} of ${Object.keys(PC_RUNS).length} rows=${Object.keys(PANE_JUDGES).length + Object.keys(PANE_EPV_JUDGES).length} findings=${errors.length}`;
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
