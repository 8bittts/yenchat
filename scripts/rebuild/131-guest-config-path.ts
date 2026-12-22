#!/usr/bin/env bun
// Which config file the candidate reads, in one disposable clone of the guest
// baseline (`_docs/16-rebuild.md` → Config files in the guest). The candidate
// is in place of the pinned release, so it is com.yenchat.yen; another identity
// never reads `~/.config/yen/config`.
//
// Usage:
//   bun scripts/rebuild/131-guest-config-path.ts --run cp-candidate --ssh <target>
//     --work <scratch dir> --forbid <user>,<host> --tar <candidate tar>
//   bun scripts/rebuild/131-guest-config-path.ts [--check]
//
// `--check` judges the record offline; without a record it passes and says so,
// because the row that reads it then still waits. A fact that fails is printed
// and keeps the row pending. Run `124-row-waits.ts` after it.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, machinePrivacyContext } from "../lib/rebuild-data";
import { forbidFromArgs, privateTokenFindings } from "./17-guest-evaluation";
import { DEFAULT_BASELINE } from "./19-guest-baseline";
import {
	cloneName,
	executeIn,
	parseParams,
	preflight,
	stageCandidate,
	step,
	waitIdle,
} from "./28-guest-run";
import { writeChecked } from "./lib/checked-write";
import { builtFromTar } from "./lib/guest-built";
import {
	caseOf,
	caseScript,
	PATH_CASES,
	PATH_KIND,
	PATH_RECORD,
	PATH_RUN,
	type PathRecord,
	pathFacts,
	pathFindings,
	pathPlanSha256,
	prepareScript,
	readPathRecord,
} from "./lib/guest-config-path";
import { identifyScript } from "./lib/guest-run";
import { replaceScript } from "./lib/guest-survival";
import { readPins } from "./lib/guest-survival-check";
import { argValue, checkWorkDir, REPO_ROOT } from "./lib/host";

function runOne(forbid: string[]): void {
	if (argValue("--run") !== PATH_RUN) throw new Error(`--run ${PATH_RUN}`);
	if (forbid.length === 0)
		throw new Error("--run needs --forbid <guest-host user>,<guest-host name>");
	const tar = argValue("--tar");
	if (!tar) throw new Error("--run needs --tar <candidate tar>");
	const target = argValue("--ssh") ?? "";
	const work = join(checkWorkDir(argValue("--work")), PATH_RUN);
	mkdirSync(work, { recursive: true });
	const built = builtFromTar(REPO_ROOT, tar, join(work, "built"));
	const pins = readPins(REPO_ROOT);
	const params = parseParams(
		(flag) =>
			({ "--run-id": PATH_RUN, "--fixture": "fresh", "--sessions": "off" })[
				flag
			],
		[],
	);
	const clone = cloneName(PATH_RUN);
	waitIdle(target);
	preflight(target, DEFAULT_BASELINE, clone);
	const { result, after } = executeIn(
		target,
		DEFAULT_BASELINE,
		clone,
		PATH_RUN,
		(steps) => {
			const go = (name: string, script: string, timeout = 300) =>
				step(steps, target, clone, name, script, timeout);
			const id = go("identify", identifyScript());
			stageCandidate(go, { target, clone, params, work, steps }, built, pins);
			go("sv-replace-candidate", replaceScript("candidate"));
			const ready = go("cp-prepare", prepareScript());
			return {
				names: [id.get("user") ?? "", id.get("host") ?? ""].filter(Boolean),
				installed: ready.get("installed_exe_sha256") ?? "",
				cases: Object.fromEntries(
					Object.keys(PATH_CASES).map((name) => [
						name,
						caseOf(go(`cp-${name}`, caseScript(name))),
					]),
				),
			};
		},
	);
	const record: PathRecord = {
		id: PATH_RUN,
		kind: PATH_KIND,
		finished: true,
		plan_sha256: pathPlanSha256(),
		candidate: {
			commit: built.record.candidate?.commit ?? "",
			executable_sha256: pins.candidate.executable_sha256,
			tar_sha256: built.record.candidate?.tar_sha256 ?? "",
		},
		installed_exe_sha256: result.installed,
		cleanup: after,
		cases: result.cases,
	};
	const text = canonicalJson(record);
	const findings = privateTokenFindings(text, {
		privacy: machinePrivacyContext(),
		forbid: [...forbid, ...result.names],
	});
	if (findings.length > 0) {
		writeFileSync(join(work, "rejected.json"), text);
		throw new Error(
			`record privacy findings: ${findings.map((f) => f.problem).join(", ")}`,
		);
	}
	writeChecked(PATH_RECORD, text);
	console.log(`RAN|guest-config-path|run=${PATH_RUN} deleted=${after.deleted}`);
}

function check(): void {
	const record = readPathRecord(REPO_ROOT);
	if (!record) {
		console.log("RAN|guest-config-path|records=0 of 1 awaiting its first run");
		return;
	}
	const findings = pathFindings(record, readPins(REPO_ROOT));
	const facts = pathFacts(record);
	for (const why of findings) console.error(`FAIL ${PATH_RECORD}: ${why}`);
	for (const f of facts)
		console.log(`${f.holds ? "HOLDS" : "FAILS"} ${f.fact}: ${f.observed}`);
	const held = facts.filter((f) => f.holds).length;
	const receipt = `guest-config-path|records=1 of 1 holds=${held} of ${facts.length} findings=${findings.length}`;
	console.log(`${findings.length > 0 ? "FAIL" : "RAN"}|${receipt}`);
	process.exitCode = findings.length > 0 ? 1 : 0;
}

if (import.meta.main) {
	if (argValue("--run") !== undefined) runOne(forbidFromArgs());
	check();
}
