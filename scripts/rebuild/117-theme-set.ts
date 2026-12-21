// The adopted bundled theme set of the candidate (`_docs/16-rebuild.md` →
// Session contracts and faults in the guest, the `117-theme-set.ts`
// paragraph): the 1,226 `GFB-theme.*` rows, each judged from an offline half
// and a live half (`lib/theme-set.ts`). The REC theme rows are
// 122-baseline-judges.ts's.
//
// `--run` drives one guest run, modeled on 104-guest-pane-contracts.ts: one
// clone of the guest baseline, a verify copy (com.yenchat.yenverify) made on
// the host by 18-make-verify-copy.sh pushed into it, persistent sessions off,
// and the steps of `lib/guest-themes.ts`. `th-candidate` sweeps every bundled
// theme; `th-control` plants an unbundled name, a user theme with one changed
// byte, a user theme under the engine's renamed name and a swapped
// `light:,dark:` pair, and must fail each fact for its own reason. The record
// goes to `rebuild/guest/themes/<run>.json`.
//
// Without `--run`, the generator writes the GFB rows as 22-baseline-compare.ts
// builds them, whose adopted theme rows take `adoptedThemeOutcome`. `--check`
// writes nothing and fails on a record finding, a set finding or a stale row.
//
// Usage:
//   bun scripts/rebuild/117-theme-set.ts --run <th-run> --ssh <target>
//     --work <scratch dir> --forbid <user>,<host> --verify <YENVerify.app>
//   bun scripts/rebuild/117-theme-set.ts            # write the judged rows
//   bun scripts/rebuild/117-theme-set.ts --check    # judge the records offline

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJson,
	canonicalJsonl,
	machinePrivacyContext,
} from "../lib/rebuild-data";
import { forbidFromArgs, privateTokenFindings } from "./17-guest-evaluation";
import { DEFAULT_BASELINE } from "./19-guest-baseline";
import {
	buildGapRows,
	GAPS_SET,
	gapCheckFindings,
	readSides,
} from "./22-baseline-compare";
import { cloneName, executeIn, preflight, push, step } from "./28-guest-run";
import { waitIdle } from "./39-guest-survival";
import { writeChecked } from "./lib/checked-write";
import { requireSafe } from "./lib/guest-remote";
import {
	identifyScript,
	judgeThemes,
	splitCollect,
	TH_RECORDS,
	TH_RUNS,
	type ThemeRecord,
	themeFindings,
	themeSteps,
} from "./lib/guest-themes";
import { argValue, checkWorkDir, REPO_ROOT } from "./lib/host";
import {
	expectedFor,
	offlineFact,
	readThemeInputs,
	setFindings,
	themeEvidence,
} from "./lib/theme-set";

const recordPath = (run: string) => `${TH_RECORDS}/${run}.json`;

function mustRun(argv: string[]): void {
	const [cmd, ...rest] = argv;
	const r = spawnSync(cmd as string, rest, { encoding: "utf8" });
	if (r.status !== 0)
		throw new Error(
			`${argv.join(" ")} exited ${r.status}: ${(r.stderr ?? "").slice(-400)}`,
		);
}

/** Pack the verify copy for the push; returns the archive and its digest. */
function packCopy(verify: string, work: string): { app: Buffer; sha: string } {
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
	return { app, sha: createHash("sha256").update(app).digest("hex") };
}

/** Stop the run when a step shows that the clone or the copy is not the one planned. */
function guard(name: string, kv: Record<string, string>): void {
	if (name === "th-tools" && kv.yen_before !== "absent")
		throw new Error("the clone already holds YEN state");
	if (name === "th-tools" && kv.user_config_before !== "absent")
		throw new Error("the clone already holds a user config folder");
	if (name === "th-app" && kv.verify_id !== "com.yenchat.yenverify")
		throw new Error("the pushed copy carries the wrong identifier");
}

function recordOf(
	run: string,
	control: boolean,
	seen: Record<string, Record<string, string>>,
): ThemeRecord {
	const { items, rest } = splitCollect(seen["th-collect"] ?? {});
	return {
		id: run,
		control,
		copy: {
			commit: seen["th-app"]?.verify_commit ?? "",
			version: seen["th-app"]?.verify_version ?? "",
			exe_sha256: seen["th-app"]?.verify_exe_sha256 ?? "",
		},
		themes: {
			count: seen["th-app"]?.themes_count ?? "",
			digest: seen["th-app"]?.themes_digest ?? "",
		},
		items,
		steps: { ...seen, "th-collect": rest },
	};
}

function runOne(forbid: string[]): void {
	const run = argValue("--run") ?? "";
	const plan = TH_RUNS[run];
	if (!plan) throw new Error(`--run ${Object.keys(TH_RUNS).join("|")}`);
	if (forbid.length === 0)
		throw new Error("--run needs --forbid <guest-host user>,<guest-host name>");
	const target = argValue("--ssh") ?? "";
	const verify = argValue("--verify") ?? "";
	if (!existsSync(join(verify, "Contents/MacOS/yenverify")))
		throw new Error(`no verify copy at ${verify}`);
	const clone = cloneName(run);
	const work = join(checkWorkDir(argValue("--work")), run);
	const { app, sha } = packCopy(verify, work);
	const inp = readThemeInputs();
	requireSafe(target, DEFAULT_BASELINE);
	requireSafe(target, clone);
	waitIdle(target);
	preflight(target, DEFAULT_BASELINE, clone);
	const seen: Record<string, Record<string, string>> = {};
	const ran = executeIn(target, DEFAULT_BASELINE, clone, run, (s) => {
		const id = step(s, target, clone, "th-identify", identifyScript());
		push(target, clone, app, "app.tgz");
		for (const st of themeSteps(sha, plan.control)) {
			const kv = Object.fromEntries(
				step(s, target, clone, st.name, st.script, st.seconds),
			);
			seen[st.name] = kv;
			writeFileSync(join(work, "seen.json"), canonicalJson(seen));
			guard(st.name, kv);
		}
		return { user: id.get("user") ?? "", host: id.get("host") ?? "" };
	});
	const record = recordOf(run, plan.control, seen);
	const text = canonicalJson({
		...record,
		guest: {
			baseline: DEFAULT_BASELINE,
			cleanup: ran.after,
			generator: "scripts/rebuild/117-theme-set.ts --run",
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
	mkdirSync(join(REPO_ROOT, TH_RECORDS), { recursive: true });
	writeChecked(recordPath(run), text);
	const facts = judgeThemes(record);
	for (const f of facts.filter((x) => !x.holds))
		console.log(`FAILS ${f.key}: ${f.observed}`);
	console.log(
		`RAN|theme-set|run=${run} control=${plan.control} facts=${facts.length} holds=${facts.filter((f) => f.holds).length} findings=${themeFindings(record, expectedFor(inp)).length} sweep_seconds=${seen["th-sweep"]?.sweep_seconds ?? "none"} deleted=${ran.after.deleted}`,
	);
}

/** Judge the committed records offline; without `--check`, write the GFB rows first. */
function check(write: boolean): void {
	const { ghostty, yen } = readSides();
	const result = buildGapRows(ghostty, yen);
	const text = canonicalJsonl(result.rows);
	if (write && readFileSync(join(REPO_ROOT, GAPS_SET), "utf8") !== text)
		writeChecked(GAPS_SET, text);
	const ev = themeEvidence();
	const adopted = result.rows.filter(
		(r) => r.surface === "theme" && r.decision === "adopt",
	);
	const names = adopted.map((r) => String(r.ghostty));
	const errors = [
		...result.problems,
		...ev.findings,
		...ev.live.findings,
		...setFindings(names, ev),
		...(write ? [] : gapCheckFindings(result)),
	];
	for (const e of errors) console.error(`FAIL ${e}`);
	const offline = names.filter((n) => offlineFact(n, ev).holds).length;
	const passed = adopted.filter((r) => r.status === "pass").length;
	const swept = [...ev.live.facts.values()].filter((f) =>
		f.key.startsWith("t."),
	);
	const records = Object.keys(TH_RUNS).filter(
		(run) => !ev.live.notStanding.get(run)?.includes("awaits"),
	).length;
	const receipt = `theme-set|records=${records} of ${Object.keys(TH_RUNS).length} rows=${adopted.length} pass=${passed} offline=${offline}/${names.length} live=${swept.filter((f) => f.holds).length}/${swept.length} findings=${errors.length}`;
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
