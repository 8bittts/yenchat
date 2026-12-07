// Trace the shipped zmx build (`_docs/16-rebuild.md` → zmx and linked
// engines): from the pinned zmx archive through each source edit of
// `scripts/48-vendor-zmx.sh`, the engine dependency and its branded module, the
// engine input id and every file it hashes, the Zig version, the build flags
// and fixed build root, to the vendored binary, its bundle row and each gate
// that checks the binary. Also locates the attach-contract lines in the zmx
// source at the pin and the app source at `app.commit`.
//
// Everything comes from the recipe, the baselines, the committed rows and a
// fresh download of the pinned archive. The recipe runs only as
// `--print-input-id`; its edits run from an empty environment on a scratch
// copy of the archive, as `05-source-inventory.ts` replays them.
//
// Usage: bun scripts/rebuild/65-zmx-trace.ts --work <scratch dir> [--check]
// Prints RAN|zmx-trace|rows=<n> edits=<n> inputs=<n> id=<id> ..., or FAIL.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJson,
	canonicalJsonl,
	type Row,
	sha256,
} from "../lib/rebuild-data";
import { setRows, writeOrCheck } from "./lib/exit-data";
import { requireGeneratedPath } from "./lib/generated-tree";
import {
	argValue,
	checkWorkDir,
	freshDir,
	gitShow,
	mustRun,
	REPO_ROOT,
	run,
} from "./lib/host";
import {
	ENGINE_BASELINE,
	enginePin,
	fetchZmxSource,
	OWNER_DOC,
	occurrences,
	RECIPE,
	type RecipeEdit,
	recipeBuild,
	recipeEdits,
	shellFunction,
	VENDORED_ZMX,
	ZMX_BASELINE,
	type ZmxPin,
	zmxPin,
} from "./lib/zmx-source";
import {
	ATTACH_PROOFS,
	engineInputId,
	locateProofs,
	type Proof,
	readInputs,
	sha256Hex,
} from "./lib/zmx-trace";

export const ZBT_ROWS = "rebuild/rows/zmx-trace.jsonl";
export const ZBT_RECORD = "rebuild/zmx/trace.json";
const MIRROR_MODULE = "yen-terminal/ghostty/src/build/YENZig.zig";
const BUNDLE_PATH = "Contents/Resources/bin/zmx";

function row(
	step: string,
	subject: string,
	facts: Record<string, unknown>,
	basis: string,
	evidence: "executed" | "source-inspected",
): Row {
	const key = subject.replace(/#/g, ".").replace(/[^A-Za-z0-9.-]+/g, "-");
	return {
		basis,
		evidence,
		facts,
		id: `ZBT-${step}.${key}`,
		owner: OWNER_DOC,
		step,
		subject,
	};
}

/** Run the recipe's own edits on a scratch copy, from an empty environment. */
function applyRecipe(work: string, tree: string, id: string): void {
	const text = readFileSync(join(REPO_ROOT, RECIPE), "utf8");
	const script = join(freshDir(work, "zmx-trace-patch"), "patch.sh");
	writeFileSync(
		script,
		`set -euo pipefail\nENGINE_ID=${JSON.stringify(id)}\n${shellFunction(text, "patch_anchor")}\n${shellFunction(text, "patch_zmx_source")}\npatch_zmx_source "$1"\n`,
	);
	const result = run("/bin/bash", [script, tree], {
		env: {
			NODE_ENV: "production",
			PATH: "/usr/bin:/bin",
			HOME: join(work, "no-home"),
			LC_ALL: "C",
		},
	});
	if (result.status !== 0)
		throw new Error(`recipe edits failed: ${result.stderr.slice(0, 400)}`);
}

function editRows(edits: RecipeEdit[], before: string, after: string): Row[] {
	const read = (dir: string, f: string) => readFileSync(join(dir, f), "utf8");
	return edits.map((e) => {
		const source = read(before, e.file);
		const found =
			e.kind === "regex"
				? (source.match(new RegExp(e.anchor, "gs")) ?? []).length
				: occurrences(source, e.anchor);
		if (found < e.min_count)
			throw new Error(`${e.key}: anchor found ${found}x in the pinned source`);
		const changed = read(after, e.file) !== source;
		if (!changed)
			throw new Error(`${e.key}: the recipe left ${e.file} unchanged`);
		return row(
			"edit",
			e.key,
			{
				anchor: e.anchor,
				file: e.file,
				kind: e.kind,
				min_count: e.min_count,
				occurrences_at_pin: found,
				replacement_sha256: sha256Hex(e.replacement),
				why: e.why,
			},
			RECIPE,
			"executed",
		);
	});
}

function inputRows(): { rows: Row[]; id: string; count: number } {
	const pin = enginePin();
	const inputs = readInputs(REPO_ROOT);
	const rows = inputs.map((f) =>
		row("input", f.rel, { sha256: sha256Hex(f.bytes) }, RECIPE, "executed"),
	);
	return {
		rows,
		id: engineInputId(pin.commit, pin.archive, inputs),
		count: inputs.length,
	};
}

function idRow(id: string, count: number, pin: ZmxPin): Row {
	const printed = mustRun("/bin/bash", [
		join(REPO_ROOT, RECIPE),
		"--print-input-id",
	]).trim();
	if (printed !== id)
		throw new Error(`recipe prints ${printed}, recomputed ${id}`);
	if (pin.build_input_id !== id)
		throw new Error(
			`${ZMX_BASELINE} records ${pin.build_input_id}, recomputed ${id}`,
		);
	return row(
		"input-id",
		"engine-input-id",
		{
			baseline: pin.build_input_id,
			formula:
				"engine-<commit[:12]>-<sha256(commit LF archive_sha256 LF, then per sorted input: path NUL sha256(file) LF)[:16]>",
			inputs: count,
			printed_by_recipe: printed,
			recomputed: id,
		},
		`${RECIPE} engine_input_id`,
		"executed",
	);
}

function engineRow(): Row {
	const engine = enginePin();
	const mirror = join(REPO_ROOT, MIRROR_MODULE);
	const present = requireGeneratedPath(
		mirror,
		"the zmx trace's branded module check",
		"run scripts/10-update-ghostty.sh",
	);
	const branded = present
		? /initInner\(b, cfg, deps, "([^"]+)"/.exec(
				readFileSync(mirror, "utf8"),
			)?.[1]
		: undefined;
	if (present && branded !== "yen-vt")
		throw new Error(`${MIRROR_MODULE} names module ${branded ?? "(none)"}`);
	return row(
		"engine",
		"zig-module",
		{
			branded_module: "yen-vt",
			branded_module_in_mirror: present,
			engine_commit: engine.commit,
			engine_archive_sha256: engine.archive,
			module_source: `${MIRROR_MODULE} (from upstream src/build/GhosttyZig.zig, renamed by the branding phases)`,
			zmx_import_name: "ghostty-vt",
		},
		`${ENGINE_BASELINE}, ${MIRROR_MODULE}`,
		present ? "executed" : "source-inspected",
	);
}

function buildRows(tree: string): Row[] {
	const build = recipeBuild(readFileSync(join(REPO_ROOT, RECIPE), "utf8"));
	const zon = readFileSync(join(tree, "build.zig.zon"), "utf8");
	const zig = /\.minimum_zig_version = "([^"]+)"/.exec(zon)?.[1];
	if (!zig) throw new Error("zmx build.zig.zon has no minimum_zig_version");
	return [
		row(
			"toolchain",
			"zig",
			{ zmx_minimum_zig_version: zig },
			"zmx build.zig.zon at the pin",
			"executed",
		),
		row("build", "zig-build", { ...build }, RECIPE, "source-inspected"),
	];
}

function outputRows(pin: ZmxPin): Row[] {
	const path = join(REPO_ROOT, VENDORED_ZMX);
	const rows: Row[] = [];
	if (
		requireGeneratedPath(
			path,
			"the zmx trace's output check",
			"run scripts/48-vendor-zmx.sh",
		)
	) {
		const digest = sha256(readFileSync(path));
		if (digest !== pin.output_sha256)
			throw new Error(
				`${VENDORED_ZMX} is ${digest}, the baseline pins ${pin.output_sha256}`,
			);
		const archs = mustRun("lipo", ["-archs", path]).trim();
		const uuid = /uuid ([0-9A-F-]{36})/.exec(
			mustRun("otool", ["-l", path]),
		)?.[1];
		rows.push(
			row(
				"output",
				VENDORED_ZMX,
				{ archs, sha256: digest, uuid: uuid ?? null },
				ZMX_BASELINE,
				"executed",
			),
		);
	}
	const bnd = setRows(REPO_ROOT, "bundle-paths").find(
		(r) => r.path === BUNDLE_PATH,
	);
	if (!bnd) throw new Error(`no bundle-paths row for ${BUNDLE_PATH}`);
	rows.push(
		row(
			"bundle",
			BUNDLE_PATH,
			{
				archs: bnd.archs,
				bnd: bnd.id,
				producer: bnd.producer,
				sha256_signed: bnd.sha256,
			},
			"rebuild/rows/bundle-paths.jsonl",
			"executed",
		),
	);
	return rows;
}

/** Each gate predicate that names zmx, with what it does when the binary is absent. */
function gateRows(): Row[] {
	return setRows(REPO_ROOT, "gate-predicates")
		.filter((r) =>
			[r.predicate, r.file, r.reason].some((v) => /zmx/i.test(String(v))),
		)
		.map((r) =>
			row(
				"gate",
				String(r.id),
				{ behavior: r.behavior, file: r.file, reason: r.reason },
				"rebuild/rows/gate-predicates.jsonl",
				"source-inspected",
			),
		);
}

function proofs(tree: string, appCommit: string): Proof[] {
	return locateProofs(ATTACH_PROOFS, (side, file) =>
		side === "zmx"
			? readFileSync(join(tree, file), "utf8")
			: gitShow(appCommit, file),
	);
}

function main(): void {
	const work = checkWorkDir(argValue("--work"));
	const check = process.argv.includes("--check");
	const pin = zmxPin();
	const reference = JSON.parse(
		readFileSync(join(REPO_ROOT, "rebuild/reference.json"), "utf8"),
	) as { app: { commit: string } };
	const { tree } = fetchZmxSource(work, pin);
	const { tree: patched } = fetchZmxSource(work, pin);
	const recipe = readFileSync(join(REPO_ROOT, RECIPE), "utf8");
	const edits = recipeEdits(recipe);
	applyRecipe(work, patched, pin.build_input_id);
	const inputs = inputRows();
	const rows: Row[] = [
		row(
			"archive",
			"zmx-archive",
			{
				commit: pin.source_commit,
				sha256: pin.source_tarball_sha256,
				upstream_version: pin.upstream_version,
				url: pin.source_archive_url,
			},
			ZMX_BASELINE,
			"executed",
		),
		...editRows(edits, tree, patched),
		engineRow(),
		idRow(inputs.id, inputs.count, pin),
		...inputs.rows,
		...buildRows(tree),
		...outputRows(pin),
		...gateRows(),
	];
	const rowsText = canonicalJsonl(rows);
	const contract = proofs(tree, reference.app.commit);
	const recordText = canonicalJson({
		app_commit: reference.app.commit,
		attach_contract: contract,
		edits: edits.length,
		input_id: inputs.id,
		inputs: inputs.count,
		rows: rows.length,
		set_digest: sha256(rowsText),
		zmx_commit: pin.source_commit,
	});
	const stale = writeOrCheck(
		REPO_ROOT,
		[
			[ZBT_ROWS, rowsText],
			[ZBT_RECORD, recordText],
		],
		check,
	);
	const receipt = `rows=${rows.length} edits=${edits.length} inputs=${inputs.count} id=${inputs.id} proofs=${contract.length}`;
	if (check && stale > 0) {
		console.error(`FAIL|zmx-trace|${receipt} stale=${stale}`);
		process.exit(1);
	}
	console.log(
		`RAN|zmx-trace|${receipt} ${check ? "stale=0" : `written=${stale}`}`,
	);
}

if (import.meta.main) main();
