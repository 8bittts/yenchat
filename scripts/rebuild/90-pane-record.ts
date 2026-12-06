// Write rebuild/pane.json (`_docs/16-rebuild.md` → Throwaway pane): the
// library the pane linked, the build info it read at run time, the header
// version against the linked version, owned code by file, the digests of the
// committed report, frames and capability set, the counts by state, the time
// spent and the provisional measurements. Offline: it reads only committed
// files, so `--check` fails when the record is stale.
//
// Usage: bun scripts/rebuild/90-pane-record.ts [--check]

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, type Row, sha256 } from "../lib/rebuild-data";
import { writeChecked } from "./lib/checked-write";
import { REPO_ROOT } from "./lib/host";
import {
	CAPABILITY_SET,
	codeByRole,
	EVIDENCE_DIR,
	FRAMES,
	ownedCode,
	PANE_DIR,
	PANE_RECORD,
	REPORT_FILE,
	RUN_FILE,
} from "./lib/pane";
import { releaseReference } from "./lib/vt-release";

// Wall-clock minutes from the start of the time box to the record commit, as
// read from the clock. The box was 180 minutes.
const TIME_SPENT_MINUTES = 30;
const TIME_BOX_MINUTES = 180;

function read(path: string): string {
	return readFileSync(join(REPO_ROOT, path), "utf8");
}

function countBy(rows: Row[], field: string): Record<string, number> {
	const out: Record<string, number> = {};
	for (const row of rows) {
		const key = String(row[field]);
		out[key] = (out[key] ?? 0) + 1;
	}
	return out;
}

export function buildRecord(): Record<string, unknown> {
	const reportText = read(REPORT_FILE);
	const report = JSON.parse(reportText) as {
		build_info: Record<string, unknown>;
		checks: unknown[];
		checks_failed: number;
		measurements: Record<string, unknown>;
	};
	const run = JSON.parse(read(RUN_FILE)) as Record<string, unknown>;
	const setText = read(`rebuild/${CAPABILITY_SET}`);
	const rows = setText
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line) as Row);
	const ref = releaseReference();
	const zipName = `ghostty-vt-${ref.version}.xcframework.zip`;
	const zipSha = ref.artifacts.find((a) => a.name === zipName)?.sha256;
	if (!zipSha || run.xcframework_sha256 !== zipSha) {
		throw new Error("the run did not link the pinned XCFramework");
	}
	const files = ownedCode(join(REPO_ROOT, PANE_DIR));
	const info = report.build_info;
	return {
		capabilities: {
			by_provider: countBy(rows, "provider"),
			by_state: countBy(rows, "state"),
			rows: rows.length,
			set_sha256: sha256(setText),
		},
		evidence: "executed",
		frames: FRAMES.map((name) => ({
			name,
			sha256: sha256(readFileSync(join(REPO_ROOT, EVIDENCE_DIR, name))),
		})),
		headless: {
			checks: report.checks.length,
			checks_failed: report.checks_failed,
			report_sha256: sha256(reportText),
		},
		library: {
			build_info: info,
			header_version: info.header_version,
			linked_version: info.version_string,
			versions_match: info.header_version === info.version_string,
			version: ref.version,
			xcframework: { name: zipName, sha256: zipSha },
		},
		measurements: {
			clean_build_seconds: run.clean_build_seconds,
			executable_bytes: run.executable_bytes,
			headless_peak_rss_bytes: run.headless_peak_rss_bytes,
			headless_wall_seconds: run.headless_wall_seconds,
			load_average_1m: run.load_average_1m,
			print_10000_lines_per_second:
				report.measurements.print_10000_lines_per_second,
			print_10000_seconds: report.measurements.print_10000_seconds,
			provisional: true,
			provisional_reason: run.provisional_reason,
		},
		owned_code: {
			by_role: codeByRole(files),
			counted_as:
				"Lines in .swift, .c and .h files that are neither blank nor only a // comment; harness files only drive the headless script.",
			files,
			total: Object.values(files).reduce((a, b) => a + b, 0),
		},
		time: {
			box_minutes: TIME_BOX_MINUTES,
			spent_minutes: TIME_SPENT_MINUTES,
		},
	};
}

function main(): void {
	const text = canonicalJson(buildRecord());
	if (process.argv.includes("--check")) {
		if (read(PANE_RECORD) !== text) {
			console.error(`FAIL|pane-record|${PANE_RECORD} is stale`);
			process.exit(1);
		}
		console.log("RAN|pane-record|check=ok");
		return;
	}
	writeChecked(PANE_RECORD, text);
	console.log(`RAN|pane-record|report=${sha256(read(REPORT_FILE))}`);
}

if (import.meta.main) main();
