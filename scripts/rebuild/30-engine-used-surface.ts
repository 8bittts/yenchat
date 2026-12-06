// List the engine surface YEN's app uses today (`_docs/16-rebuild.md` →
// Engine surface): every embedder function with its Swift call sites split by
// inherited, patched and YEN-owned file, every action tag, every binding
// action the app or its key table names, every config key the app reads,
// every engine CLI action and every runtime callback.
//
// A file's owner comes from comparing the mirror copy with the branded
// pristine upstream file at the engine pin. The upstream digests are committed
// so tests/193 can re-derive the rows from the mirror without the upstream tree.
//
// Usage: bun scripts/rebuild/30-engine-used-surface.ts
//          --upstream <pristine source tree ghostty-<engine commit>>

import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { canonicalJson, canonicalJsonl, sha256 } from "../lib/rebuild-data";
import { parseBaselineText } from "../lib/rebuild-reference";
import { writeChecked } from "./lib/checked-write";
import {
	brandUpstream,
	digestEntries,
	EMBEDDER_HEADER,
	MIRROR_DIR,
	ownerCounts,
	readMirrorInputs,
	UPSTREAM_SWIFT_FILE,
	USED_RECORD_FILE,
	USED_SET_FILE,
	upstreamSwiftDigests,
	usedSummary,
	usedSurfaceRows,
} from "./lib/engine-used";
import { argValue, REPO_ROOT } from "./lib/host";

function engineCommit(): string {
	const reference = JSON.parse(
		readFileSync(join(REPO_ROOT, "rebuild/reference.json"), "utf8"),
	) as { engine: { commit: string } };
	const baseline = parseBaselineText(
		readFileSync(join(REPO_ROOT, "yen-terminal/.ghostty-baseline"), "utf8"),
	);
	if (baseline.upstream_commit !== reference.engine.commit) {
		throw new Error("the mirror baseline is not the reference engine pin");
	}
	return reference.engine.commit;
}

function main(): void {
	const commit = engineCommit();
	const upstream = argValue("--upstream");
	if (!upstream || basename(upstream) !== `ghostty-${commit}`) {
		throw new Error(`--upstream <ghostty-${commit} source tree> is required`);
	}
	const mirror = join(REPO_ROOT, MIRROR_DIR);
	if (!existsSync(join(mirror, EMBEDDER_HEADER))) {
		throw new Error(`${MIRROR_DIR}/${EMBEDDER_HEADER} is missing`);
	}
	const mirrorHeader = readFileSync(join(mirror, EMBEDDER_HEADER), "utf8");
	const upstreamHeader = readFileSync(
		join(upstream, "include/ghostty.h"),
		"utf8",
	);
	if (brandUpstream(upstreamHeader) !== mirrorHeader) {
		throw new Error("the mirror header is not the branded upstream header");
	}
	const digests = upstreamSwiftDigests(upstream);
	const inputs = readMirrorInputs(mirror, digests);
	const rows = usedSurfaceRows(inputs);
	const rowsText = canonicalJsonl(rows);
	writeChecked(
		UPSTREAM_SWIFT_FILE,
		canonicalJson({
			engine_commit: commit,
			evidence: "source-inspected",
			files: digestEntries(digests),
			method:
				"sha256 of each upstream macos/Sources Swift file after brandUpstream() in scripts/rebuild/lib/engine-used.ts",
		}),
	);
	writeChecked(`rebuild/${USED_SET_FILE}`, rowsText);
	writeChecked(
		USED_RECORD_FILE,
		canonicalJson({
			engine_commit: commit,
			evidence: "source-inspected",
			header_matches_branded_upstream: true,
			kinds: usedSummary(rows),
			mirror_header_sha256: sha256(mirrorHeader),
			rows_sha256: sha256(rowsText),
			swift_files: ownerCounts(inputs.files),
			upstream_header_sha256: sha256(upstreamHeader),
		}),
	);
	const fns = usedSummary(rows).function;
	console.log(
		`RAN|engine-used|rows=${rows.length} functions=${fns?.listed} called=${fns?.used} swift_files=${inputs.files.length}`,
	);
}

if (import.meta.main) main();
