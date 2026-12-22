// Offline checks that the pinned rebuild reference still matches its sources
// of truth at the reference commits, and that every listed upstream VT commit
// has a matrix row. `_docs/16-rebuild.md` owns the contract; tests/190 runs it.

import { type Finding, sortKeys } from "./rebuild-data";

/** Reads a file as it is at a commit (`git show <commit>:<path>`). */
export type ShowAtCommit = (commit: string, path: string) => string;

type Json = Record<string, unknown>;

export function parseBaselineText(text: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const line of text.split("\n")) {
		const match = /^([a-z0-9_]+)=(.*)$/.exec(line.trim());
		if (match?.[1] !== undefined && match[2] !== undefined)
			out[match[1]] = match[2];
	}
	return out;
}

function compare(
	findings: Finding[],
	where: string,
	recorded: unknown,
	actual: unknown,
): void {
	if (JSON.stringify(sortKeys(recorded)) !== JSON.stringify(sortKeys(actual))) {
		findings.push({
			where,
			problem: `drift: recorded ${JSON.stringify(recorded)}, source has ${JSON.stringify(actual)}`,
		});
	}
}

function releaseDrift(record: Json, show: ShowAtCommit): Finding[] {
	const findings: Finding[] = [];
	const release = record.release as Json;
	const source = JSON.parse(
		show(String(release.record_commit), "public/stable/version.json"),
	) as Json;
	for (const key of ["version", "url", "sha256"]) {
		compare(findings, `release.${key}`, release[key], source[key]);
	}
	compare(findings, "release.min_os", release.min_os, source.minOS);
	return findings;
}

function vendorDrift(
	record: Json,
	show: ShowAtCommit,
	baselinePaths: string[],
): Finding[] {
	const findings: Finding[] = [];
	const app = record.app as Json;
	const vendors = (record.vendors ?? {}) as Record<string, Json>;
	const keys: string[] = [];
	for (const path of baselinePaths) {
		const key = /\.([a-z0-9]+)-baseline$/.exec(path)?.[1] ?? path;
		keys.push(key);
		const source = {
			...parseBaselineText(show(String(app.commit), path)),
			baseline_path: path,
		};
		compare(findings, `vendors.${key}`, vendors[key], source);
	}
	compare(findings, "vendors (keys)", Object.keys(vendors).sort(), keys.sort());
	const engine = record.engine as Json;
	const ghostty = vendors.ghostty ?? {};
	compare(findings, "engine.commit", engine.commit, ghostty.upstream_commit);
	compare(
		findings,
		"engine.source_archive_sha256",
		engine.source_archive_sha256,
		ghostty.source_archive_sha256,
	);
	compare(
		findings,
		"engine.source_archive_url",
		engine.source_archive_url,
		ghostty.source_archive_url,
	);
	compare(findings, "zmx.baseline", (record.zmx as Json).baseline, vendors.zmx);
	return findings;
}

/**
 * Compare the reference record with the release record, tag and vendor
 * baselines as they are at its own commits; a routine bump of the working
 * tree never moves it.
 */
export function referenceDriftFindings(
	record: Json,
	show: ShowAtCommit,
	baselinePaths: string[],
): Finding[] {
	if (baselinePaths.length === 0) {
		return [{ where: "vendors", problem: "no baselines at the app commit" }];
	}
	return [
		...releaseDrift(record, show),
		...vendorDrift(record, show, baselinePaths),
	];
}
