// The reference tests of the CLI rows in a disposable guest clone with no
// developer tools (`_docs/16-rebuild.md` → Reference tests in the guest),
// modeled on 106-guest-session-dir.ts, 101-guest-isolation.ts and
// 99-guest-sessions.ts: one clone of the guest baseline per run, the signed
// candidate tar staged as the session runs stage it, and a pushed `bun` with
// the 8 test files and their support files under a digest manifest. The
// tests run against the staged bundle's own product files; the control runs
// them against a copy with one fixed ssh option removed. The guest steps are
// `lib/guest-tests.ts`; the record goes to `rebuild/guest/tests/<run>.json`.
// Without `--run`, the generator writes the 11 rows its table names
// (`GT_JUDGES`) and leaves every other row alone. A row passes only when every
// test of its named files passed in `gt-candidate` and both records stand; a
// failing test keeps the row pending, because a fail goes to the lead before
// it reaches a row.
//
// Usage:
//   bun scripts/rebuild/119-guest-tests.ts --run <gt-run> --ssh <target>
//     --work <scratch dir> --forbid <user>,<host> --tar <signed candidate tar>
//   bun scripts/rebuild/119-guest-tests.ts            # write the judged rows
//   bun scripts/rebuild/119-guest-tests.ts --check    # judge the records offline

import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
	canonicalJson,
	machinePrivacyContext,
	sha256,
} from "../lib/rebuild-data";
import { forbidFromArgs, privateTokenFindings } from "./17-guest-evaluation";
import { DEFAULT_BASELINE } from "./19-guest-baseline";
import { cloneName, executeIn, preflight, push, step } from "./28-guest-run";
import { waitIdle } from "./39-guest-survival";
import { writeChecked } from "./lib/checked-write";
import { builtFromTar, checkBuiltInstall } from "./lib/guest-built";
import { requireSafe } from "./lib/guest-remote";
import { identifyScript } from "./lib/guest-run";
import { judgedText } from "./lib/guest-sessions-ess";
import { readPins } from "./lib/guest-survival-check";
import {
	type BundleEntry,
	GT_FILES,
	GT_JUDGES,
	GT_RECORDS,
	GT_RUNS,
	GT_SUPPORT,
	type GtExpect,
	type GtRecord,
	gtFacts,
	gtFindings,
	gtNotStanding,
	gtScf,
	gtSteps,
	manifestText,
	productFiles,
	productMapText,
	recordFrom,
} from "./lib/guest-tests";
import { argValue, checkWorkDir, REPO_ROOT } from "./lib/host";

const ROOT_JSON = "rebuild/build/candidate/root.json";
const recordPath = (run: string) => `${GT_RECORDS}/${run}.json`;

/** What a record must show: the candidate manifest's product files and the pinned candidate. */
export function expectOf(root = REPO_ROOT): GtExpect {
	const manifest = (
		JSON.parse(readFileSync(join(root, ROOT_JSON), "utf8")) as {
			bundle_manifest: BundleEntry[];
		}
	).bundle_manifest;
	const pins = readPins(root);
	return {
		product: productFiles(manifest),
		candidate: {
			commit: pins.candidate.commit,
			manifest_sha256: pins.candidate.manifest_sha256,
			executable_sha256: pins.candidate.executable_sha256,
		},
	};
}

/** The rows file with each row of the table judged from the records. */
export function gtRowsText(
	file: string,
	text: string,
	records: GtRecord[],
	expect: GtExpect,
): string {
	const judges = GT_JUDGES[file];
	if (!judges) throw new Error(`no judges for ${file}`);
	return judgedText(
		text,
		judges,
		gtScf(records),
		gtNotStanding(records, expect),
	);
}

/** The committed records. */
export function readGtRecords(root = REPO_ROOT): GtRecord[] {
	const dir = join(root, GT_RECORDS);
	if (!existsSync(dir)) return [];
	return readdirSync(dir)
		.filter((n) => n.endsWith(".json"))
		.sort()
		.map((n) => JSON.parse(readFileSync(join(dir, n), "utf8")) as GtRecord);
}

/** A finding for each rows file that differs from what the table gives. */
export function gtRowsFindingsOf(
	root = REPO_ROOT,
	expect = expectOf(root),
): string[] {
	const records = readGtRecords(root);
	return Object.keys(GT_JUDGES).flatMap((file) => {
		const text = readFileSync(join(root, file), "utf8");
		return text === gtRowsText(file, text, records, expect)
			? []
			: [`${file} is stale: run bun scripts/rebuild/119-guest-tests.ts`];
	});
}

/** A finding for each committed record that does not stand or does not pass the privacy scan. */
export function gtRecordFindings(
	root = REPO_ROOT,
	expect = expectOf(root),
): string[] {
	const privacy = machinePrivacyContext();
	return readGtRecords(root).flatMap((r) => [
		...gtFindings(r, expect),
		...privateTokenFindings(canonicalJson(r), { privacy, forbid: [] }).map(
			(f) => `${r.id}: privacy ${f.problem}`,
		),
	]);
}

function mustRun(argv: string[], cwd = REPO_ROOT): void {
	const [cmd, ...rest] = argv;
	const r = spawnSync(cmd as string, rest, { cwd, encoding: "utf8" });
	if (r.status !== 0)
		throw new Error(
			`${argv.join(" ")} exited ${r.status}: ${(r.stderr ?? "").slice(-400)}`,
		);
}

/**
 * The tools archive: `bin/bun`, the test and support files of HEAD under
 * `repo/`, `product.map`, and `manifest.sha` with the digest of every other
 * file, which the guest checks. The bun is the one this generator runs
 * under, as 101 pushes it.
 */
export function toolsArchive(
	work: string,
	expect: GtExpect,
	bun = process.execPath,
): { archive: Buffer; manifestSha: string; files: number; bunSha: string } {
	const tools = join(work, "tools");
	if (existsSync(tools)) throw new Error(`${tools} already exists`);
	mkdirSync(join(tools, "repo"), { recursive: true });
	mkdirSync(join(tools, "bin"));
	const paths = [...Object.keys(GT_FILES), ...GT_SUPPORT];
	mustRun([
		"/bin/sh",
		"-c",
		`git archive --format=tar HEAD -- ${paths.join(" ")} | tar -xf - -C "${join(tools, "repo")}"`,
	]);
	copyFileSync(bun, join(tools, "bin", "bun"));
	mustRun(["/bin/chmod", "755", join(tools, "bin", "bun")]);
	writeFileSync(join(tools, "product.map"), productMapText(expect.product));
	const digests: Record<string, string> = {
		"bin/bun": sha256(readFileSync(join(tools, "bin", "bun"))),
		"product.map": sha256(readFileSync(join(tools, "product.map"))),
	};
	for (const p of paths) {
		const f = join(tools, "repo", p);
		if (!existsSync(f)) throw new Error(`HEAD has no ${p}`);
		digests[`repo/${p}`] = sha256(readFileSync(f));
	}
	if (digests["bin/bun"] !== sha256(readFileSync(bun)))
		throw new Error("the copied bun is not the running bun");
	const manifest = manifestText(digests);
	writeFileSync(join(tools, "manifest.sha"), manifest);
	mustRun(["/usr/bin/tar", "-czf", join(work, "tools.tgz"), "-C", tools, "."]);
	return {
		archive: readFileSync(join(work, "tools.tgz")),
		manifestSha: sha256(manifest),
		files: Object.keys(digests).length,
		bunSha: digests["bin/bun"] as string,
	};
}

/** Why a step's markers stop the run. */
function stopAfter(
	name: string,
	kv: Map<string, string>,
	expect: GtExpect,
	bunSha: string,
): string | null {
	if (name === "gt-tools" && kv.get("yen_before") !== "absent")
		return "the clone already holds YEN state";
	if (name === "gt-tools" && kv.get("bun_sha256") !== bunSha)
		return "the guest's bun is not the pinned bun";
	if (name === "gt-devtools" && kv.get("developer_dir") !== "absent")
		return "the clone has developer tools";
	if (
		name === "gt-stage" &&
		kv.get("executable_sha256") !== expect.candidate.executable_sha256
	)
		return "the staged candidate is not the pinned executable";
	return null;
}

function runOne(forbid: string[]): void {
	const run = argValue("--run") ?? "";
	const plan = GT_RUNS[run];
	if (!plan) throw new Error(`--run ${Object.keys(GT_RUNS).join("|")}`);
	if (forbid.length === 0)
		throw new Error("--run needs --forbid <guest-host user>,<guest-host name>");
	const tar = argValue("--tar") ?? "";
	const target = argValue("--ssh") ?? "";
	const work = join(checkWorkDir(argValue("--work")), run);
	mkdirSync(work, { recursive: true });
	const expect = expectOf();
	const built = builtFromTar(REPO_ROOT, tar, join(work, "built"));
	const candidate = built.record.candidate;
	if (!candidate) throw new Error("the tar names no candidate");
	const tools = toolsArchive(work, expect);
	const steps = gtSteps(run, {
		tools_sha256: sha256(tools.archive),
		manifest_sha256: tools.manifestSha,
		app_sha256: built.record.archive_sha256,
	});
	const clone = cloneName(run);
	requireSafe(target, DEFAULT_BASELINE);
	requireSafe(target, clone);
	waitIdle(target);
	preflight(target, DEFAULT_BASELINE, clone);
	const seen: Record<string, Record<string, string>> = {};
	const ran = executeIn(target, DEFAULT_BASELINE, clone, run, (s) => {
		const id = step(s, target, clone, "identify", identifyScript());
		push(target, clone, tools.archive, "tools.tgz");
		push(target, clone, built.archive, "app.tgz");
		for (const st of steps) {
			const kv = step(s, target, clone, st.name, st.script, st.seconds);
			seen[st.name] = Object.fromEntries(kv);
			writeFileSync(join(work, "seen.json"), canonicalJson(seen));
			if (st.name === "gt-stage") checkBuiltInstall(kv, built.record);
			const stop = stopAfter(st.name, kv, expect, tools.bunSha);
			if (stop) throw new Error(stop);
		}
		return { user: id.get("user") ?? "", host: id.get("host") ?? "" };
	});
	const names = [...forbid, ran.result.user, ran.result.host].filter(Boolean);
	const inputs = {
		candidate: {
			commit: candidate.commit,
			manifest_sha256: candidate.manifest_sha256,
			tar_sha256: candidate.tar_sha256,
			archive_sha256: built.record.archive_sha256,
			executable_sha256: seen["gt-stage"]?.executable_sha256 ?? "",
		},
		tools: {
			sha256: sha256(tools.archive),
			manifest_sha256: tools.manifestSha,
			files: tools.files,
			bun_sha256: tools.bunSha,
		},
	};
	const record = recordFrom(run, seen, inputs, names);
	const text = canonicalJson({
		...record,
		guest: {
			baseline: DEFAULT_BASELINE,
			cleanup: ran.after,
			generator: "scripts/rebuild/119-guest-tests.ts --run",
		},
	});
	const findings = privateTokenFindings(text, {
		privacy: machinePrivacyContext(),
		forbid: names,
	});
	if (findings.length > 0) {
		writeFileSync(join(work, "record.json"), text);
		console.log(`stopped=record privacy findings`);
		throw new Error(
			`record privacy findings: ${findings.map((f) => f.problem).join(", ")}`,
		);
	}
	mkdirSync(join(REPO_ROOT, GT_RECORDS), { recursive: true });
	writeChecked(recordPath(run), text);
	const facts = gtFacts(record);
	for (const f of facts.filter((x) => !x.holds))
		console.log(`FAILS ${f.fact}: ${f.observed}`);
	const tests = record.files.flatMap((f) => f.tests);
	console.log(
		`RAN|guest-tests|run=${run} control=${plan.control} files=${record.files.length} tests=${tests.length} passed=${tests.filter((t) => t.result === "passed").length} failed=${tests.filter((t) => t.result === "failed").length} findings=${gtFindings(record, expect).length} deleted=${ran.after.deleted}`,
	);
}

function check(write: boolean): void {
	const expect = expectOf();
	const records = readGtRecords();
	if (write)
		for (const file of Object.keys(GT_JUDGES))
			writeChecked(
				file,
				gtRowsText(
					file,
					readFileSync(join(REPO_ROOT, file), "utf8"),
					records,
					expect,
				),
			);
	const errors = [
		...gtRecordFindings(REPO_ROOT, expect),
		...gtRowsFindingsOf(REPO_ROOT, expect),
	];
	for (const e of errors) console.error(`FAIL ${e}`);
	const rows = Object.values(GT_JUDGES).reduce(
		(n, j) => n + Object.keys(j).length,
		0,
	);
	const receipt = `guest-tests|records=${records.length} of ${Object.keys(GT_RUNS).length} rows=${rows} findings=${errors.length}`;
	if (errors.length > 0) {
		console.error(`FAIL|${receipt}`);
		console.log(`stopped=${errors.length} findings`);
	} else console.log(`RAN|${receipt}`);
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
