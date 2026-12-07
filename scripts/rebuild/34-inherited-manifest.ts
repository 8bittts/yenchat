// Write the inherited-file manifest of the tracked host (`_docs/16-rebuild.md`
// → Upstream tracking for the tracked host): one `UIF` row per upstream file
// the 1.313 app compiles, bundles or ships, pinned by its git blob at the
// engine pin, plus the compact TSV a shell gate reads and a summary.
//
// The rows come from the upstream clone at the pin and the committed source
// and bundle inventory, never from the mirror's working files; the two are
// cross-checked and any file the app uses that neither the manifest nor the
// pair manifest covers fails the run.
//
// Usage: bun scripts/rebuild/34-inherited-manifest.ts
//          --ghostty-repo <clone of ghostty-org/ghostty> [--check]

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, canonicalJsonl, type Row } from "../lib/rebuild-data";
import { memberships, readInventoryData } from "./70-inventory-coverage";
import { writeChecked } from "./lib/checked-write";
import { argValue, REPO_ROOT } from "./lib/host";
import {
	blobSha256,
	listTree,
	readBlobs,
	resolveCommit,
	showText,
} from "./lib/host-git";
import {
	buildManifest,
	engineScopeCount,
	HOST_SCOPE,
	headerLicense,
	type Label,
	MANIFEST_TSV,
	manifestSummary,
	PAIR_MANIFEST,
	parsePairManifest,
	renderManifestTsv,
	SUMMARY_FILE,
	UIF_SET_FILE,
	type UpstreamFile,
} from "./lib/host-inherited";

function rows(file: string): Row[] {
	return readFileSync(join(REPO_ROOT, "rebuild", file), "utf8")
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line) as Row);
}

/** Inventory label per fact row, plus each change input under its key. */
export function inventoryLabels(root: string): Map<string, Label> {
	const data = readInventoryData(root);
	const disposition = new Map(
		data.groups.map((g) => [String(g.id), String(g.disposition)]),
	);
	const labels = new Map<string, Label>();
	for (const [key, ids] of memberships(data)) {
		const group = ids[0];
		if (ids.length !== 1 || !group) continue;
		labels.set(key, { group, disposition: disposition.get(group) ?? "none" });
	}
	for (const row of data.facts.get("change-inputs") ?? []) {
		const label = labels.get(`change-inputs:${row.id}`);
		if (label) labels.set(`change-inputs:${row.key}`, label);
	}
	return labels;
}

function upstreamLicense(repo: string, pin: string): string {
	const text = showText(repo, pin, "LICENSE");
	if (!text.startsWith("MIT License")) {
		throw new Error(`LICENSE at ${pin} is not the MIT License`);
	}
	return "MIT";
}

function upstreamFiles(
	repo: string,
	pin: string,
): { files: Map<string, UpstreamFile>; ownLicense: Map<string, string> } {
	const tree = listTree(repo, pin, HOST_SCOPE);
	const blobs = readBlobs(
		repo,
		[...tree.values()].map((e) => e.blob),
	);
	const digests = blobSha256(blobs);
	const files = new Map<string, UpstreamFile>();
	const ownLicense = new Map<string, string>();
	for (const [path, entry] of tree) {
		files.set(path, {
			blob: entry.blob,
			sha256: digests.get(entry.blob) as string,
		});
		const line = headerLicense(
			(blobs.get(entry.blob) as Buffer).toString("utf8"),
		);
		if (line) ownLicense.set(path, line);
	}
	return { files, ownLicense };
}

function compare(path: string, text: string): boolean {
	const full = join(REPO_ROOT, path);
	return existsSync(full) && readFileSync(full, "utf8") === text;
}

function main(): void {
	const repo = argValue("--ghostty-repo");
	if (!repo)
		throw new Error(
			"--ghostty-repo <clone of ghostty-org/ghostty> is required",
		);
	const reference = JSON.parse(
		readFileSync(join(REPO_ROOT, "rebuild/reference.json"), "utf8"),
	) as { engine: { commit: string } };
	const pin = resolveCommit(repo, reference.engine.commit);
	const { files, ownLicense } = upstreamFiles(repo, pin);
	const sources = rows("rows/source-files.jsonl");
	const inputs = {
		pin,
		upstream: files,
		sources,
		bundle: rows("rows/bundle-paths.jsonl"),
		pairs: parsePairManifest(
			readFileSync(join(REPO_ROOT, PAIR_MANIFEST), "utf8"),
		),
		labels: inventoryLabels(REPO_ROOT),
		ownLicense,
		license: upstreamLicense(repo, pin),
	};
	const manifest = buildManifest(inputs);
	for (const f of manifest.findings)
		console.log(`FAIL|${f.where}|${f.problem}`);
	if (manifest.findings.length > 0) process.exit(1);
	const outputs: [string, string][] = [
		[`rebuild/${UIF_SET_FILE}`, canonicalJsonl(manifest.rows)],
		[MANIFEST_TSV, renderManifestTsv(pin, manifest.rows)],
		[
			SUMMARY_FILE,
			canonicalJson(
				manifestSummary(inputs, manifest.rows, engineScopeCount(sources)),
			),
		],
	];
	if (process.argv.includes("--check")) {
		const stale = outputs.filter(([path, text]) => !compare(path, text));
		for (const [path] of stale) console.log(`FAIL|${path}|stale`);
		console.log(
			`${stale.length === 0 ? "RAN" : "FAIL"}|inherited-manifest|check rows=${manifest.rows.length} stale=${stale.length}`,
		);
		process.exit(stale.length === 0 ? 0 : 1);
	}
	for (const [path, text] of outputs) writeChecked(path, text);
	console.log(
		`RAN|inherited-manifest|revision=${pin.slice(0, 12)} rows=${manifest.rows.length} findings=0`,
	);
}

if (import.meta.main) main();
