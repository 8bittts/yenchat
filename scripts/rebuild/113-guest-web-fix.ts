// The `yen web` fix in a disposable guest clone without the Command Line Tools
// (`_docs/16-rebuild.md` → The yen web fix in the guest), modeled on
// 106-guest-session-dir.ts: one clone of the guest baseline per run. The
// candidate pushes a verify copy (com.yenchat.yenverify) made on the host by
// 18-make-verify-copy.sh; the control installs the pinned 1.313 DMG of
// `rebuild/reference.json`, whose CLI posts to every YEN, so its clone must
// hold no other YEN and is deleted after the run. The guest steps are
// `lib/guest-web-fix.ts`; the record goes to `rebuild/guest/web-fix/<run>.json`.
// No row judges the record yet: `--check` judges each record on its own, and a
// candidate fact that fails or a control fact that holds is a finding.
//
// Usage:
//   bun scripts/rebuild/113-guest-web-fix.ts --run wf-candidate --ssh <target>
//     --work <scratch dir> --forbid <user>,<host> --verify <YENVerify.app>
//   bun scripts/rebuild/113-guest-web-fix.ts --run wf-control --ssh <target>
//     --work <scratch dir> --forbid <user>,<host>
//   bun scripts/rebuild/113-guest-web-fix.ts --check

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
	judgeWebFix,
	type ReleaseDmg,
	type WebFixRecord,
	WF_RECORDS,
	WF_RUNS,
	webFixFindings,
	webFixSteps,
} from "./lib/guest-web-fix";
import { argValue, checkWorkDir, REPO_ROOT } from "./lib/host";

const recordPath = (run: string) => `${WF_RECORDS}/${run}.json`;

/** The pinned release the control installs. */
export function releaseDmg(root = REPO_ROOT): ReleaseDmg & { version: string } {
	const ref = JSON.parse(
		readFileSync(join(root, "rebuild/reference.json"), "utf8"),
	) as { release: { url: string; sha256: string; version: string } };
	return {
		url: ref.release.url,
		sha256: ref.release.sha256,
		version: ref.release.version,
	};
}

/** The committed web-fix records. */
export function readWebFixRecords(root = REPO_ROOT): WebFixRecord[] {
	const dir = join(root, WF_RECORDS);
	if (!existsSync(dir)) return [];
	return readdirSync(dir)
		.filter((n) => n.endsWith(".json"))
		.sort()
		.map((n) => JSON.parse(readFileSync(join(dir, n), "utf8")) as WebFixRecord);
}

/** Every finding of the committed records against the signed candidate. */
export function webFixFindingsOf(root = REPO_ROOT): string[] {
	const commit = signedCommit(root);
	return readWebFixRecords(root).flatMap((r) => webFixFindings(r, commit));
}

function mustRun(argv: string[]): void {
	const [cmd, ...rest] = argv;
	const r = spawnSync(cmd as string, rest, { encoding: "utf8" });
	if (r.status !== 0)
		throw new Error(
			`${argv.join(" ")} exited ${r.status}: ${(r.stderr ?? "").slice(-400)}`,
		);
}

/** The candidate's pushed copy as `app.tgz` and its digest; the control pushes nothing. */
function packCopy(work: string): { app: Buffer; sha: string } {
	const verify = argValue("--verify") ?? "";
	if (!existsSync(join(verify, "Contents/MacOS/yenverify")))
		throw new Error(`no verify copy at ${verify}`);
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

/** The record of one run from the markers each step printed and the clone's cleanup. */
export function recordOf(
	run: string,
	seen: Record<string, Record<string, string>>,
	cleanup: Record<string, unknown>,
): WebFixRecord {
	const control = WF_RUNS[run]?.control ?? false;
	const i = seen["wf-install"] ?? {};
	const a = seen["wf-app"] ?? {};
	return {
		id: run,
		control,
		app: control
			? { commit: "", version: i.version ?? "", exe_sha256: i.exe_sha256 ?? "" }
			: {
					commit: a.verify_commit ?? "",
					version: a.verify_version ?? "",
					exe_sha256: a.verify_exe_sha256 ?? "",
				},
		steps: seen,
		guest: { cleanup: cleanup as { deleted?: boolean } },
	};
}

/** Write the record after the privacy scan, which also forbids the guest's own user and host names. */
function writeRecord(
	record: WebFixRecord,
	cleanup: Record<string, unknown>,
	forbid: string[],
	work: string,
): void {
	const text = canonicalJson({
		...record,
		guest: {
			baseline: DEFAULT_BASELINE,
			cleanup,
			generator: "scripts/rebuild/113-guest-web-fix.ts --run",
		},
	});
	const findings = privateTokenFindings(text, {
		privacy: machinePrivacyContext(),
		forbid,
	});
	if (findings.length > 0) {
		writeFileSync(join(work, "record.json"), text);
		throw new Error(
			`record privacy findings: ${findings.map((f) => f.problem).join(", ")}`,
		);
	}
	writeChecked(recordPath(record.id), text);
}

function runOne(forbid: string[]): void {
	const run = argValue("--run") ?? "";
	const plan = WF_RUNS[run];
	if (!plan) throw new Error(`--run ${Object.keys(WF_RUNS).join("|")}`);
	if (forbid.length === 0)
		throw new Error("--run needs --forbid <guest-host user>,<guest-host name>");
	const target = argValue("--ssh") ?? "";
	const clone = cloneName(run);
	const work = join(checkWorkDir(argValue("--work")), run);
	mkdirSync(work, { recursive: true });
	const release = releaseDmg();
	if (release.version !== "1.313")
		throw new Error(`the reference is ${release.version}, not 1.313`);
	const copy = plan.control ? null : packCopy(work);
	const commit = signedCommit();
	requireSafe(target, DEFAULT_BASELINE);
	requireSafe(target, clone);
	waitIdle(target);
	preflight(target, DEFAULT_BASELINE, clone);
	const seen: Record<string, Record<string, string>> = {};
	const ran = executeIn(target, DEFAULT_BASELINE, clone, run, (s) => {
		const id = step(s, target, clone, "identify", identifyScript());
		if (copy) push(target, clone, copy.app, "app.tgz");
		for (const st of webFixSteps(run, copy?.sha ?? "0".repeat(64), release)) {
			seen[st.name] = Object.fromEntries(
				step(s, target, clone, st.name, st.script, st.seconds),
			);
			writeFileSync(join(work, "seen.json"), canonicalJson(seen));
		}
		return { user: id.get("user") ?? "", host: id.get("host") ?? "" };
	});
	const record = recordOf(run, seen, ran.after);
	const names = [ran.result.user, ran.result.host].filter(Boolean);
	writeRecord(record, ran.after, [...forbid, ...names], work);
	const facts = judgeWebFix(record);
	for (const f of facts)
		console.log(`${f.holds ? "HOLDS" : "FAILS"} ${f.fact}: ${f.observed}`);
	console.log(
		`RAN|guest-web-fix|run=${run} control=${plan.control} facts=${facts.length} holds=${facts.filter((f) => f.holds).length} findings=${webFixFindings(record, commit).length} deleted=${ran.after.deleted}`,
	);
}

function check(): void {
	const records = readWebFixRecords();
	const errors = webFixFindingsOf();
	for (const e of errors) console.error(`FAIL ${e}`);
	const receipt = `guest-web-fix|records=${records.length} of ${Object.keys(WF_RUNS).length} findings=${errors.length}`;
	if (errors.length > 0) console.error(`FAIL|${receipt}`);
	else console.log(`RAN|${receipt}`);
	process.exitCode = errors.length > 0 ? 1 : 0;
}

function main(): void {
	if (argValue("--run") !== undefined) {
		runOne(forbidFromArgs());
		return;
	}
	check();
}

if (import.meta.main) main();
