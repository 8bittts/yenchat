// Write the EFD rows: one per effect option of the pinned libghostty-vt
// headers, with the direct VT pane's callback or off decision, the reason,
// the reference engine's behavior at the engine pin, and the checks that
// prove the answer (`_docs/16-rebuild.md` → Direct VT pane → Effects).
// Fails when an effect has no decision, when yen-vt registers an option
// differently from its decision, or when a check is not a declared test.
// --verify-reference also reads the untracked reference mirror and requires
// each cited line to hold its quote.
//
// Usage: bun scripts/rebuild/94-vt-effect-decisions.ts [--check] [--verify-reference]
// Prints RAN|vt-effect-decisions|rows=<n> callback=<n> off=<n> executed=<n> findings=0 stale=0.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJsonl, type Row } from "../lib/rebuild-data";
import { writeOrCheck } from "./lib/exit-data";
import { REPO_ROOT } from "./lib/host";
import {
	EFD_ROWS,
	EFFECTS_SOURCE,
	type EffectInputs,
	effectFindings,
	effectRows,
	REFERENCE_FILE,
	referenceFindings,
} from "./lib/vt-pane-effects";
import {
	declaredTests,
	PACKAGE_DIR,
	REPORT_FILE,
	readSources,
} from "./lib/vt-pane-run";

export function readEffectInputs(root: string = REPO_ROOT): EffectInputs {
	const release = readFileSync(
		join(root, "rebuild/rows/vt-release.jsonl"),
		"utf8",
	)
		.trim()
		.split("\n")
		.map(
			(l) =>
				JSON.parse(l) as { kind?: string; name?: string; value_type?: string },
		);
	const effectOptions = release
		.filter(
			(r) =>
				r.kind === "option" &&
				/^GHOSTTY_TERMINAL_OPT_/.test(r.name ?? "") &&
				/Fn$/.test(r.value_type ?? ""),
		)
		.map((r) => r.name as string)
		.sort();
	const reportPath = join(root, REPORT_FILE);
	const passedTests = existsSync(reportPath)
		? ((
				JSON.parse(readFileSync(reportPath, "utf8")) as {
					passed_tests: string[];
				}
			).passed_tests ?? null)
		: null;
	return {
		effectOptions,
		effectsSource: readFileSync(join(root, EFFECTS_SOURCE), "utf8"),
		declaredTests: declaredTests(readSources(root, `${PACKAGE_DIR}/Tests`)),
		passedTests,
	};
}

export function effectOutput(inputs: EffectInputs): string {
	return canonicalJsonl(effectRows(inputs) as Row[]);
}

function main(): void {
	const check = process.argv.includes("--check");
	const inputs = readEffectInputs();
	const findings = effectFindings(inputs);
	if (inputs.effectOptions.length === 0)
		findings.push({ where: "vt-release", problem: "no effect options found" });
	if (process.argv.includes("--verify-reference")) {
		const mirror = join(REPO_ROOT, REFERENCE_FILE);
		if (!existsSync(mirror))
			findings.push({
				where: REFERENCE_FILE,
				problem: "the reference mirror is missing",
			});
		else findings.push(...referenceFindings(readFileSync(mirror, "utf8")));
	}
	for (const f of findings) console.error(`FAIL ${f.where}: ${f.problem}`);
	const rows = effectRows(inputs);
	const stale =
		findings.length > 0
			? 0
			: writeOrCheck(REPO_ROOT, [[EFD_ROWS, effectOutput(inputs)]], check);
	const count = (k: string, v: unknown) =>
		rows.filter((r) => r[k] === v).length;
	const receipt = `rows=${rows.length} callback=${count("decision", "callback")} off=${count("decision", "off")} executed=${count("evidence", "executed")} findings=${findings.length}`;
	if (findings.length > 0 || (check && stale > 0)) {
		console.error(`FAIL|vt-effect-decisions|${receipt} stale=${stale}`);
		process.exit(1);
	}
	console.log(
		`RAN|vt-effect-decisions|${receipt} ${check ? "stale=0" : `written=${stale}`}`,
	);
}

if (import.meta.main) main();
