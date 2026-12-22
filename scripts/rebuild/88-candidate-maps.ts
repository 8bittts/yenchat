// Judge the candidate root's committed records (`_docs/16-rebuild.md` →
// Clean-root builds and maps → Candidate root).
//
// Reads only committed records: the candidate receipt, audit and controls
// (`86`, `87`), the engine shader cause and `yen-app/engine.json`. The run
// fails when a record is no evidence for this tree (`recordFindings`): other
// host inputs, a receipt whose commit, source step and bundle stamp disagree,
// an engine that was not admitted or differs outside its debug sections, a
// LaunchServices record left, an isolation failure, an audit finding, a
// vendored binary that is not the commit's pin, or a control that did not
// fail for its reason alone.
//
// Usage: bun scripts/rebuild/88-candidate-maps.ts
// Prints RAN|candidate-records|findings=0 ..., or FAIL and exit 1.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { commitVendorPins } from "./lib/build-root";
import { buildFiles } from "./lib/candidate-builds";
import { ENGINE_LIBRARY } from "./lib/candidate-root";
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
	type PinnedCopy,
	recordFindings,
} from "./lib/candidate-root-check";
import {
	ENGINE_SHADER,
	type EngineShaderCause,
	shaderCauseFindings,
	type Toolchain,
} from "./lib/engine-shader-cause";
import { REPO_ROOT } from "./lib/host";
import { hostInputs } from "./lib/host-inputs";
import { ENGINE_FILE, type EngineDecl } from "./lib/tracked-host";

function readJson<T>(path: string): T {
	const full = join(REPO_ROOT, path);
	if (!existsSync(full)) throw new Error(`${path} is missing`);
	return JSON.parse(readFileSync(full, "utf8")) as T;
}

interface AuditRecord {
	findings: unknown[];
	bundle_paths: number;
	vendored_copies?: PinnedCopy[];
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
	const record = readJson<CandidateRecord>(CANDIDATE_RECORD);
	const audit = readJson<AuditRecord>(CANDIDATE_AUDIT);
	const controls = readJson<CandidateControls>(CANDIDATE_CONTROLS);
	const decl = readJson<EngineDecl>(ENGINE_FILE);
	const shader = shaderCauseFindings(
		optional<EngineShaderCause>(ENGINE_SHADER),
		engineLibraries(record, decl),
		causeToolchains(),
	);
	const pins = commitVendorPins(REPO_ROOT, record.commit);
	const findings = [
		...recordFindings({
			record,
			audit,
			controls,
			current: hostInputs(REPO_ROOT),
			decl,
			pins,
			covered: shader.covered,
		}),
		...shader.findings,
	];
	if (findings.length > 0) {
		for (const f of findings) console.error(`FINDING|candidate-records|${f}`);
		throw new Error(`${findings.length} findings`);
	}
	console.log(
		`RAN|candidate-records|findings=0 bundle_paths=${audit.bundle_paths} vendored=${pins.length} controls=${controls.controls.length}`,
	);
}

if (import.meta.main) {
	try {
		main();
	} catch (error) {
		console.error(`FAIL|candidate-records|${(error as Error).message}`);
		process.exit(1);
	}
}
