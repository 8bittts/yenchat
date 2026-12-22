// Judge the candidate root's committed records (`_docs/16-rebuild.md` →
// Clean-root builds and maps → Candidate root).
//
// Reads only committed records: the candidate receipt, audit and controls
// (`86`, `87`) and `yen-app/engine.json`. The run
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
import {
	CANDIDATE_AUDIT,
	CANDIDATE_CONTROLS,
} from "./lib/candidate-root-audit";
import { CANDIDATE_RECORD } from "./lib/candidate-root-build";
import {
	type CandidateControls,
	type CandidateRecord,
	type PinnedCopy,
	recordFindings,
} from "./lib/candidate-root-check";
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

function main(): void {
	const record = readJson<CandidateRecord>(CANDIDATE_RECORD);
	const audit = readJson<AuditRecord>(CANDIDATE_AUDIT);
	const controls = readJson<CandidateControls>(CANDIDATE_CONTROLS);
	const decl = readJson<EngineDecl>(ENGINE_FILE);
	const pins = commitVendorPins(REPO_ROOT, record.commit);
	const findings = recordFindings({
		record,
		audit,
		controls,
		current: hostInputs(REPO_ROOT),
		decl,
		pins,
	});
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
