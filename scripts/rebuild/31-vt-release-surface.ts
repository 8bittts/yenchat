// List the released libghostty-vt surface (`_docs/16-rebuild.md` → Engine
// surface): every public function, type, callback, option, data key and enum
// constant of the pinned XCFramework's headers, and every optional feature of
// the release's feature table. Each download must match the digest pinned in
// rebuild/reference.json and its SHA256SUMS line.
//
// Usage: bun scripts/rebuild/31-vt-release-surface.ts --work <scratch dir>

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, canonicalJsonl, sha256 } from "../lib/rebuild-data";
import { writeChecked } from "./lib/checked-write";
import { argValue, checkWorkDir } from "./lib/host";
import {
	fetchRelease,
	headerTreeDigest,
	listHeaders,
	RELEASE_RECORD_FILE,
	RELEASE_SET_FILE,
	releaseSurfaceRows,
} from "./lib/vt-release";

function kindCounts(rows: Record<string, unknown>[]): Record<string, number> {
	const out: Record<string, number> = {};
	for (const row of rows)
		out[String(row.kind)] = (out[String(row.kind)] ?? 0) + 1;
	return out;
}

function main(): void {
	const work = checkWorkDir(argValue("--work"));
	const release = fetchRelease(work);
	const featuresHtml = readFileSync(
		join(release.docs, "features.html"),
		"utf8",
	);
	const rows = releaseSurfaceRows(release.headers, featuresHtml);
	const rowsText = canonicalJsonl(rows);
	const effects = rows.filter(
		(r) =>
			r.enum === "GhosttyTerminalOption" &&
			typeof r.value_type === "string" &&
			r.value_type.endsWith("Fn"),
	).length;
	writeChecked(`rebuild/${RELEASE_SET_FILE}`, rowsText);
	writeChecked(
		RELEASE_RECORD_FILE,
		canonicalJson({
			effects,
			evidence: "source-inspected",
			features_html_sha256: sha256(featuresHtml),
			header_files: listHeaders(release.headers).length,
			header_tree_sha256: headerTreeDigest(release.headers),
			kinds: kindCounts(rows),
			rows_sha256: sha256(rowsText),
			slice: "macos-arm64_x86_64",
			version: release.version,
			xcframework: release.xcframeworkZip,
		}),
	);
	console.log(
		`RAN|vt-release|rows=${rows.length} effects=${effects} xcframework=${release.xcframeworkZip.sha256}`,
	);
}

if (import.meta.main) main();
