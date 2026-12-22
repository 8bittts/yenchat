// The candidate on the config files a user can have, broken ones among them,
// in one disposable clone of the guest baseline (`_docs/16-rebuild.md` →
// Config files in the guest).
//
// The run puts the candidate in place of the pinned release, reads each
// fixture of `lib/guest-config.ts` with `+validate-config` and
// `+show-config`, and launches the app once on each fixture and once on the
// preferences of an older version.
//
// Usage:
//   bun scripts/rebuild/98-guest-config.ts --run --ssh <target> --work <scratch dir>
//     --forbid <user>,<host> --tar <candidate tar> [--baseline yen-ref-base]
//   bun scripts/rebuild/98-guest-config.ts [--check] [--forbid <user>,<host>]
//
// The default mode writes the outcome of the 2 authored rows the record
// judges (run `124-row-waits.ts` after it); `--check` judges the record and those rows offline
// (`lib/guest-config-check.ts`).

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJson,
	machinePrivacyContext,
	sha256,
} from "../lib/rebuild-data";
import { forbidFromArgs, privateTokenFindings } from "./17-guest-evaluation";
import { DEFAULT_BASELINE } from "./19-guest-baseline";
import {
	type Context,
	cloneName,
	executeIn,
	parseParams,
	preflight,
	push,
	stageCandidate,
	step,
	waitIdle,
} from "./28-guest-run";
import { writeChecked } from "./lib/checked-write";
import { builtFromTar } from "./lib/guest-built";
import {
	CONFIG_FIXTURES,
	CONFIG_KIND,
	fixtureBytes,
	fixturesScript,
	LAUNCHES,
	launchOf,
	launchScript,
	planSha256,
	readOf,
	readScript,
} from "./lib/guest-config";
import {
	CONFIG_RECORD,
	type ConfigRecord,
	checkFindings,
	rowFiles,
} from "./lib/guest-config-check";
import { identifyScript } from "./lib/guest-run";
import { replaceScript } from "./lib/guest-survival";
import { type Pins, readPins } from "./lib/guest-survival-check";
import { argValue, checkWorkDir, REPO_ROOT } from "./lib/host";

const RUN = "config";

/** The fixture files as a tar of one folder per fixture. */
export function fixtureArchive(work: string): Buffer {
	const dir = mkdtempSync(join(work, "fx-"));
	for (const f of CONFIG_FIXTURES) {
		mkdirSync(join(dir, f.id));
		for (const file of f.files)
			writeFileSync(join(dir, f.id, file.name), fixtureBytes(file));
	}
	const tar = spawnSync("/usr/bin/tar", ["-czf", "-", "-C", dir, "."], {
		maxBuffer: 64 * 1024 * 1024,
		env: { NODE_ENV: "production", COPYFILE_DISABLE: "1" },
	});
	if (tar.status !== 0 || !tar.stdout?.length)
		throw new Error("fixture tar failed");
	return tar.stdout;
}

type Facts = Pick<ConfigRecord, "reads" | "launches"> & { names: string[] };

function guestPart(
	ctx: Context,
	built: ReturnType<typeof builtFromTar>,
	pins: Pins,
): Facts {
	const go = (name: string, script: string, timeout = 300) =>
		step(ctx.steps, ctx.target, ctx.clone, name, script, timeout);
	const id = go("identify", identifyScript());
	stageCandidate(go, ctx, built, pins);
	go("sv-replace-candidate", replaceScript("candidate"));
	const fixtures = fixtureArchive(ctx.work);
	push(ctx.target, ctx.clone, fixtures, "fx.tgz");
	go("cf-fixtures", fixturesScript(sha256(fixtures)));
	const read = go("cf-read", readScript(), 1800);
	return {
		names: [id.get("user") ?? "", id.get("host") ?? ""].filter(Boolean),
		reads: Object.fromEntries(
			CONFIG_FIXTURES.map((f) => [f.id, readOf(read, f.id)]),
		),
		launches: Object.fromEntries(
			LAUNCHES.map((launch) => [
				launch,
				launchOf(go(`cf-launch-${launch}`, launchScript(launch)), launch),
			]),
		),
	};
}

function runConfig(forbid: string[]): void {
	const target = argValue("--ssh") ?? "";
	const baseline = argValue("--baseline") ?? DEFAULT_BASELINE;
	const clone = cloneName(RUN);
	const scratch = join(checkWorkDir(argValue("--work")), RUN);
	mkdirSync(scratch, { recursive: true });
	const tar = argValue("--tar");
	if (!tar) throw new Error("--run needs --tar <candidate tar>");
	const built = builtFromTar(REPO_ROOT, tar, join(scratch, "built"));
	const pins = readPins(REPO_ROOT);
	const params = parseParams(
		(flag) =>
			({ "--run-id": RUN, "--fixture": "fresh", "--sessions": "off" })[flag],
		[],
	);
	const waited = waitIdle(target);
	const hostBefore = preflight(target, baseline, clone);
	const { result, boot, after, steps } = executeIn(
		target,
		baseline,
		clone,
		RUN,
		(s) =>
			guestPart(
				{ target, clone, params, work: scratch, steps: s },
				built,
				pins,
			),
	);
	const { names, ...facts } = result;
	const record: ConfigRecord = {
		id: RUN,
		kind: CONFIG_KIND,
		evidence: "executed",
		finished: true,
		generator: "scripts/rebuild/98-guest-config.ts --run",
		plan_sha256: planSha256(),
		candidate: {
			commit: built.record.candidate?.commit ?? "",
			executable_sha256: pins.candidate.executable_sha256,
			manifest_sha256: built.record.candidate?.manifest_sha256 ?? "",
			tar_sha256: built.record.candidate?.tar_sha256 ?? "",
		},
		boot,
		cleanup: after,
		host_before: hostBefore,
		idle_wait_seconds: waited,
		steps,
		...facts,
	};
	const text = canonicalJson(record);
	const findings = privateTokenFindings(text, {
		privacy: machinePrivacyContext(),
		forbid: [...forbid, ...names],
	});
	if (findings.length > 0) {
		writeFileSync(join(scratch, "rejected.json"), text);
		throw new Error(
			`record privacy findings: ${findings.map((f) => f.problem).join(", ")}`,
		);
	}
	writeChecked(CONFIG_RECORD, text);
	console.log(
		`RAN|guest-config|run=${RUN} fixtures=${CONFIG_FIXTURES.length} launches=${LAUNCHES.length} deleted=${after.deleted}`,
	);
}

function main(): void {
	const forbid = forbidFromArgs();
	if (process.argv.includes("--run")) {
		if (forbid.length === 0)
			throw new Error(
				"--run needs --forbid <guest-host user>,<guest-host name>",
			);
		runConfig(forbid);
		return;
	}
	if (!process.argv.includes("--check"))
		for (const [path, text] of rowFiles(REPO_ROOT, forbid))
			writeChecked(path, text);
	const findings = checkFindings(REPO_ROOT, forbid);
	for (const f of findings) console.error(`FAIL ${f}`);
	const receipt = `guest-config|fixtures=${CONFIG_FIXTURES.length} launches=${LAUNCHES.length} findings=${findings.length}`;
	if (findings.length > 0) {
		console.error(`FAIL|${receipt}`);
		process.exit(1);
	}
	console.log(`RAN|${receipt}`);
}

if (import.meta.main) main();
