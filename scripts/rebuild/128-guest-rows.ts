// Close what 3 acceptance rows left to a person, in disposable guest clones
// (`_docs/16-rebuild.md` → Keychain, repair scripts and a 1x display in the
// guest): the Cursor key in a real Keychain, the 3 repair scripts in a filled
// home, and the image on a display that is not Retina.
//
// --run makes one clone of the guest baseline, runs one plan of `ROW_RUNS`,
//   deletes the clone and writes `rebuild/guest/rows/<run>.json`. `--image` is
//   the image that the release gates judged; only a copy of it is opened. Lists
//   and pictures stay in the work folder.
// --check judges the committed records offline. 124-row-waits.ts writes the rows.
//
// Usage:
//   bun scripts/rebuild/128-guest-rows.ts --run <rr-run> --ssh <target> --work <scratch dir>
//     --forbid <user>,<host> [--image <dmg>]
//   bun scripts/rebuild/128-guest-rows.ts [--check]
// Prints RAN|guest-rows|... or FAIL and exits 1.

import { spawnSync } from "node:child_process";
import {
	cpSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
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
	install,
	parseParams,
	preflight,
	pullScratch,
	push,
	screenshot,
	step,
	waitIdle,
} from "./28-guest-run";
import { writeChecked } from "./lib/checked-write";
import { bootGuest, stopGuest } from "./lib/guest-boot";
import { requireSafe } from "./lib/guest-remote";
import {
	judgeRow,
	ROW_RUNS,
	type RowRecord,
	readRowFacts,
	readRowRecords,
	recordPath,
	rowFindings,
	rowSteps,
	type Steps,
} from "./lib/guest-rows";
import { compileMode } from "./lib/guest-rows-display";
import { compileProbe } from "./lib/guest-rows-keychain";
import {
	CLEAR,
	LISTS,
	type List,
	type Listing,
	listFile,
	parseListing,
	REPAIR_SOURCES,
	repairFacts,
	withExtraPaths,
} from "./lib/guest-rows-repair";
import { identifyScript, toolsScript } from "./lib/guest-run";
import { argValue, checkWorkDir, REPO_ROOT } from "./lib/host";

interface Payload {
	name: "probe" | "sources.tgz" | "app.dmg" | "displaymode";
	data: Buffer;
}

/** The repair scripts in the folder shape they expect, with the control's 2 extra deletes. */
function sourcesTar(scratch: string, control: boolean): Buffer {
	const tree = mkdtempSync(join(scratch, "sources-"));
	for (const path of REPAIR_SOURCES) {
		mkdirSync(dirname(join(tree, path)), { recursive: true });
		cpSync(join(REPO_ROOT, path), join(tree, path));
	}
	if (control) {
		const text = readFileSync(join(tree, CLEAR), "utf8");
		writeFileSync(join(tree, CLEAR), withExtraPaths(text));
	}
	const tar = spawnSync("/usr/bin/tar", ["-czf", "-", "-C", tree, "."], {
		env: { ...process.env, COPYFILE_DISABLE: "1" },
	});
	if (tar.status !== 0 || tar.stdout.length === 0)
		throw new Error("the tar of the scripts failed");
	return tar.stdout;
}

function payloadsOf(run: string, scratch: string, image: string): Payload[] {
	const plan = ROW_RUNS[run];
	if (plan?.part === "keychain") {
		const probe = compileProbe(REPO_ROOT, scratch);
		return [{ name: "probe", data: readFileSync(probe) }];
	}
	if (plan?.part === "repair") {
		const data = sourcesTar(scratch, plan.breaks.length > 0);
		return [{ name: "sources.tgz", data }];
	}
	const tool = compileMode(REPO_ROOT, scratch);
	return [
		{ name: "app.dmg", data: readFileSync(image) },
		{ name: "displaymode", data: readFileSync(tool) },
	];
}

/** The image that the release gates judged, by digest; the Keychain runs need none. */
function imageArg(run: string): { path: string; sha: string } {
	if (ROW_RUNS[run]?.part === "keychain") return { path: "", sha: "" };
	const path = argValue("--image") ?? "";
	const sha = sha256(readFileSync(path));
	if (sha !== readRowFacts(REPO_ROOT).image_sha256)
		throw new Error("--image is not the image that the release gates judged");
	return { path, sha };
}

/** Bring a picture of the clone's screen to the work folder, and give its digest. */
function picture(ctx: Context, scratch: string, name: string): string {
	const shot = screenshot(ctx.target, ctx.clone);
	if (!shot) throw new Error(`no picture ${name}`);
	writeFileSync(join(scratch, name), shot);
	return sha256(shot);
}

interface Result {
	user: string;
	host: string;
	seen: Steps;
	pictures: Record<string, string>;
}

function guestPart(ctx: Context, scratch: string, payloads: Payload[]): Result {
	const { target, clone, steps, params } = ctx;
	const id = step(steps, target, clone, "identify", identifyScript());
	step(steps, target, clone, "tools", toolsScript());
	if (payloads[0]?.name === "sources.tgz") install(ctx);
	for (const p of payloads) push(target, clone, p.data, p.name);
	const digests = payloads.map((p) => sha256(p.data));
	const seen: Steps = {};
	const pictures: Record<string, string> = {};
	for (const s of rowSteps(params.runId, digests)) {
		seen[s.name] = Object.fromEntries(
			step(steps, target, clone, s.name, s.script, s.seconds),
		);
		writeFileSync(join(scratch, "seen.json"), canonicalJson(seen));
		if (s.restart) {
			stopGuest(target, clone);
			bootGuest(target, clone);
		}
		if (s.pull) pullScratch(target, clone, s.pull, join(scratch, s.pull));
		if (s.picture) pictures[s.picture] = picture(ctx, scratch, s.picture);
	}
	return {
		user: id.get("user") ?? "",
		host: id.get("host") ?? "",
		seen,
		pictures,
	};
}

/** The part of the record that is not what the steps printed. */
function evidence(run: string, scratch: string, result: Result) {
	const part = ROW_RUNS[run]?.part;
	if (part === "display") return { pictures: result.pictures };
	if (part !== "repair") return {};
	const lists = Object.fromEntries(
		LISTS.map((l) => [
			l,
			parseListing(readFileSync(join(scratch, listFile(l)), "utf8")),
		]),
	) as Record<List, Listing>;
	return { repair: repairFacts(lists) };
}

function runOne(run: string, forbid: string[]): void {
	const plan = ROW_RUNS[run];
	if (!plan) throw new Error(`--run ${Object.keys(ROW_RUNS).join("|")}`);
	if (forbid.length === 0)
		throw new Error("--run needs --forbid <guest-host user>,<guest-host name>");
	const image = imageArg(run);
	const target = argValue("--ssh") ?? "";
	const clone = cloneName(run);
	requireSafe(target, DEFAULT_BASELINE);
	requireSafe(target, clone);
	const work = checkWorkDir(argValue("--work"));
	const scratch = mkdtempSync(join(work, `${run}-`));
	const payloads = payloadsOf(run, scratch, image.path);
	const params = parseParams(
		(flag) =>
			({
				"--run-id": run,
				"--fixture": "fresh",
				"--sessions": "off",
				"--app": image.path ? `file:${image.path}` : "reference",
				"--sha256": image.sha,
				"--version": argValue("--version") ?? "2.000",
			})[flag],
		[],
	);
	waitIdle(target);
	preflight(target, DEFAULT_BASELINE, clone);
	const ran = executeIn(target, DEFAULT_BASELINE, clone, run, (steps) =>
		guestPart({ target, clone, params, work, steps }, scratch, payloads),
	);
	const record: RowRecord = {
		run,
		image_sha256: image.sha,
		sources: readRowFacts(REPO_ROOT).sources[plan.part],
		steps: ran.result.seen,
		...evidence(run, scratch, ran.result),
		deleted: ran.after.deleted === true,
	};
	const text = canonicalJson({
		...record,
		guest: {
			baseline: DEFAULT_BASELINE,
			cleanup: ran.after,
			generator: "scripts/rebuild/128-guest-rows.ts --run",
		},
	});
	const findings = [
		...rowFindings(record, readRowFacts(REPO_ROOT)),
		...privateTokenFindings(text, {
			privacy: machinePrivacyContext(),
			forbid: [...forbid, ran.result.user, ran.result.host].filter(Boolean),
		}).map((f) => `record privacy: ${f.problem}`),
	];
	for (const f of judgeRow(record))
		console.log(`FACT|${f.fact}|${f.holds ? "holds" : "fails"}|${f.observed}`);
	if (findings.length > 0) {
		writeFileSync(join(scratch, "rejected.json"), text);
		for (const f of findings) console.error(`FINDING|${f}`);
		console.error(`FAIL|guest-rows|run=${run} findings=${findings.length}`);
		process.exit(1);
	}
	writeChecked(recordPath(run), text);
	console.log(
		`RAN|guest-rows|run=${run} steps=${ran.steps.length} deleted=${record.deleted} kept=${scratch}`,
	);
}

/** A finding for each run with no record and each record that does not stand. */
export function rowRecordFindings(root = REPO_ROOT): string[] {
	const records = readRowRecords(root);
	const facts = readRowFacts(root);
	return Object.keys(ROW_RUNS).flatMap((run) => {
		const record = records.find((r) => r.run === run);
		return record ? rowFindings(record, facts) : [`${run}: no record`];
	});
}

function check(): void {
	const findings = rowRecordFindings();
	for (const f of findings) console.error(`FINDING|${f}`);
	console.log(
		`${findings.length === 0 ? "RAN" : "FAIL"}|guest-rows|runs=${Object.keys(ROW_RUNS).length} findings=${findings.length}`,
	);
	if (findings.length > 0) process.exit(1);
}

if (import.meta.main) {
	const run = argValue("--run");
	if (run === undefined) check();
	else runOne(run, forbidFromArgs());
}
