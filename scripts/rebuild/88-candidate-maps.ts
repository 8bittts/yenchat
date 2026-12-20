// Write and check the candidate root's dependency and link map rows
// (`_docs/16-rebuild.md` → Clean-root builds and maps → Candidate root).
//
// Reads only committed records: the candidate receipt, audit and controls
// (`86`, `87`), the reference root's `DLM` rows and `yen-app/engine.json`.
// Each candidate map entry becomes a `CLM` row compared with the reference
// row of the same subject; each difference needs an authored cause
// (`MAP_CAUSES`). The run fails when a record is no evidence for this tree
// (`recordFindings`): other host inputs, a receipt whose commit, source step
// and bundle stamp disagree, an engine that was not admitted or differs
// outside its debug sections, a LaunchServices record left, an isolation
// failure, an audit finding, or a control that did not fail for its reason alone.
// A later build's receipt (`lib/candidate-builds.ts`) is judged by the same
// receipt rules; the audit, the controls and the maps are of the first build.
//
// Usage: bun scripts/rebuild/88-candidate-maps.ts [--check]
// Prints RAN|candidate-maps|rows=<n> differences=<n> causes=<n> stale=0, or FAIL and exit 1.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, canonicalJsonl, type Row } from "../lib/rebuild-data";
import { rowId } from "./25-build-audit";
import { commitVendorPins, vendoredPinsSha256 } from "./lib/build-root";
import { buildFiles, LATER_BUILDS } from "./lib/candidate-builds";
import { CANDIDATE_DIR, ENGINE_LIBRARY } from "./lib/candidate-root";
import {
	CANDIDATE_AUDIT,
	CANDIDATE_CONTROLS,
} from "./lib/candidate-root-audit";
import {
	CANDIDATE_RECORD,
	CANDIDATE_TOOLCHAIN,
} from "./lib/candidate-root-build";
import {
	type CandidateControls,
	type CandidateRecord,
	CLM_ROWS,
	type Covered,
	causeFindings,
	clmRows,
	MAP_CAUSES,
	type MapCompare,
	mapDifferences,
	type PinnedCopy,
	pinnedReferenceMap,
	recordFindings,
	rootFindings,
	toolchainUuidRows,
} from "./lib/candidate-root-check";
import {
	ENGINE_SHADER,
	type EngineShaderCause,
	shaderCauseFindings,
} from "./lib/engine-shader-cause";
import { writeOrCheck } from "./lib/exit-data";
import { REPO_ROOT } from "./lib/host";
import { type HostInputs, hostInputs } from "./lib/host-inputs";
import type { Toolchain } from "./lib/toolchain-cause";
import { TOOLCHAIN_UUIDS, type ToolchainUuids } from "./lib/toolchain-uuids";
import { ENGINE_FILE, type EngineDecl } from "./lib/tracked-host";

export const MAP_COMPARE = `${CANDIDATE_DIR}/map-compare.json`;
const DLM_ROWS = "rebuild/rows/dependency-link-map.jsonl";
/** The reference root whose audit wrote the `DLM` rows. */
const REFERENCE_ROOT = "rebuild/build/root-a.json";

function readJson<T>(path: string): T {
	const full = join(REPO_ROOT, path);
	if (!existsSync(full)) throw new Error(`${path} is missing`);
	return JSON.parse(readFileSync(full, "utf8")) as T;
}

function readRows(path: string): Row[] {
	return readFileSync(join(REPO_ROOT, path), "utf8")
		.split("\n")
		.filter((l) => l.length > 0)
		.map((l) => JSON.parse(l) as Row);
}

interface AuditRecord {
	findings: unknown[];
	bundle_paths: number;
	dependency_map: {
		engine: { commit: string; archive_sha256: string };
		swift_packages: Row[];
		vendored: { path: string; sha256: string }[];
		zig_packages_engine: string[];
	};
	engine_archive: Row | null;
	link_map: Row[];
	/** The pinned vendored copies whose UUIDs 87 accepted, by bundle path. */
	vendored_copies?: PinnedCopy[];
}

/** The candidate map in the reference rows' shape, from the committed audit. */
export function candidateMap(audit: AuditRecord): Row[] {
	const d = audit.dependency_map;
	const rows: Row[] = [
		...d.zig_packages_engine.map((name) => ({
			id: rowId("DLM", "zig.engine", name),
			kind: "zig-package",
			subject: name,
		})),
		...d.swift_packages.map((pin) => ({
			id: rowId("DLM", "swift", String(pin.identity)),
			kind: "swift-package",
			revision: pin.revision,
			subject: pin.identity,
			version: pin.version,
		})),
		...d.vendored.map((v) => ({
			id: rowId("DLM", "vendor", v.path),
			kind: "vendored",
			sha256: v.sha256,
			subject: v.path,
		})),
		{
			archive: audit.engine_archive,
			id: "DLM-engine.pin",
			kind: "engine",
			sha256: d.engine.archive_sha256,
			subject: d.engine.commit,
		},
		...audit.link_map.map((m) => ({
			archs: m.archs,
			id: rowId("DLM", "macho", String(m.path)),
			kind: "macho",
			linked: m.linked,
			rpaths: m.rpaths,
			subject: m.path,
			uuids: m.uuids,
		})),
	];
	return rows;
}

/** Why a later build's receipt is no evidence for this tree; `49 --check` proves its bundle equal to the first. */
export function laterReceiptFindings(
	root: string,
	current: HostInputs,
	decl: EngineDecl,
	pinsAt: (commit: string) => string,
	covered: Covered = null,
): string[] {
	return LATER_BUILDS.flatMap((build) => {
		const path = join(root, buildFiles(build).receipt);
		if (!existsSync(path)) return [];
		const record = JSON.parse(readFileSync(path, "utf8")) as CandidateRecord;
		return rootFindings(
			record,
			current,
			decl,
			pinsAt(record.commit),
			covered,
		).map((f) => `build ${build}: ${f}`);
	});
}

/** The digest of the vendor pins at a commit of this repository. */
function pinsAt(commit: string): string {
	return vendoredPinsSha256(commitVendorPins(REPO_ROOT, commit));
}

interface Toolchains {
	reference: Toolchain;
	host: Toolchain;
}

/** The reference record's toolchain and the candidate's pinned one, which the toolchain causes name. */
function causeToolchains(): Toolchains {
	const t = readJson<{
		toolchain: { xcode: { build: string }; sdk: { build: string } };
	}>("rebuild/reference.json").toolchain;
	return {
		reference: { xcode_build: t.xcode.build, sdk_build: t.sdk.build },
		host: {
			xcode_build: CANDIDATE_TOOLCHAIN.xcode_build,
			sdk_build: CANDIDATE_TOOLCHAIN.sdk_build,
		},
	};
}

/** Linked libraries count without versions only when the candidate and the reference root were built on other toolchains. */
function mapCompare(record: CandidateRecord): MapCompare {
	const of = (t: Toolchain | undefined) => `${t?.xcode_build}/${t?.sdk_build}`;
	const reference = readJson<{ toolchain?: Toolchain }>(
		REFERENCE_ROOT,
	).toolchain;
	return { versionFree: of(record.toolchain) !== of(reference) };
}

const optional = <T>(path: string): T | null =>
	existsSync(join(REPO_ROOT, path)) ? readJson<T>(path) : null;

/** The engine library each record names: the declaration, the first receipt and a second build's receipt. */
function engineLibraries(record: CandidateRecord, decl: EngineDecl) {
	const lib = (files: { path: string; sha256: string }[] | undefined) =>
		files?.find((f) => f.path === ENGINE_LIBRARY)?.sha256 ?? "";
	const second = optional<CandidateRecord>(buildFiles("2").receipt);
	return {
		declared: lib(decl.files),
		first: lib(record.engine.files),
		second: second ? lib(second.engine.files) : undefined,
	};
}

function main(): void {
	const check = process.argv.includes("--check");
	const record = readJson<CandidateRecord>(CANDIDATE_RECORD);
	const audit = readJson<AuditRecord>(CANDIDATE_AUDIT);
	const controls = readJson<CandidateControls>(CANDIDATE_CONTROLS);
	const decl = readJson<EngineDecl>(ENGINE_FILE);
	const current = hostInputs(REPO_ROOT);
	const toolchains = causeToolchains();
	const how = mapCompare(record);
	const shader = shaderCauseFindings(
		optional<EngineShaderCause>(ENGINE_SHADER),
		engineLibraries(record, decl),
		toolchains,
	);
	const judged = [
		...recordFindings({
			record,
			audit,
			controls,
			current,
			decl,
			pins: pinsAt(record.commit),
			covered: shader.covered,
		}),
		...laterReceiptFindings(REPO_ROOT, current, decl, pinsAt, shader.covered),
		...shader.findings,
	];
	const candidate = candidateMap(audit);
	// Vendored paths are judged against the built commit's pins, the rest against 1.313.
	const pinned = pinnedReferenceMap(
		readRows(DLM_ROWS),
		commitVendorPins(REPO_ROOT, record.commit),
		audit.vendored_copies ?? [],
	);
	judged.push(...pinned.findings);
	const uuids = toolchainUuidRows(
		pinned.rows,
		optional<ToolchainUuids>(TOOLCHAIN_UUIDS),
		toolchains,
	);
	judged.push(...uuids.findings);
	const reference = uuids.rows;
	if (candidate.length === 0 || reference.length === 0)
		throw new Error("a map is empty");
	const differences = mapDifferences(candidate, reference, how);
	const causes = causeFindings(differences, MAP_CAUSES);
	const rows = clmRows(candidate, reference, MAP_CAUSES, how);
	const stale = writeOrCheck(
		REPO_ROOT,
		[
			[CLM_ROWS, canonicalJsonl(rows)],
			[
				MAP_COMPARE,
				canonicalJson({
					causes: MAP_CAUSES,
					differences,
					linked_compared: how.versionFree
						? "install names and weak flags: the recorded toolchains differ"
						: "install names with versions: one toolchain pair",
					evidence: "executed",
					sides: { candidate: candidate.length, reference: reference.length },
				}),
			],
		],
		check,
	);
	const failures = [
		...judged,
		...causes,
		...(check && stale > 0 ? [`stale=${stale}`] : []),
	];
	if (failures.length > 0) {
		for (const f of failures) console.error(`FINDING|candidate-maps|${f}`);
		throw new Error(`${failures.length} findings`);
	}
	console.log(
		`RAN|candidate-maps|rows=${rows.length} differences=${differences.length} causes=${MAP_CAUSES.length} ${check ? "stale=0" : `written=${stale}`}`,
	);
}

if (import.meta.main) {
	try {
		main();
	} catch (error) {
		console.error(`FAIL|candidate-maps|${(error as Error).message}`);
		process.exit(1);
	}
}
