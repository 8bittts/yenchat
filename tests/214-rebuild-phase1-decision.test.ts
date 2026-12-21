import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	machinePrivacyContext,
	privacyFindings,
	type Row,
	sha256,
} from "../scripts/lib/rebuild-data";
import {
	comparisonOutput,
	readComparisonData,
} from "../scripts/rebuild/74-pane-budget-comparison";
import {
	decisionOutput,
	readDecisionData,
} from "../scripts/rebuild/75-phase1-decision";
import {
	comparableVerdict,
	comparisonFindings,
	OPERATOR_COMMAND,
	PXD_RECORD,
	PXD_ROWS,
	rowFindings,
} from "../scripts/rebuild/lib/exit-decision";
import {
	DECISION_RECORD,
	type DecisionInputs,
	decide,
	decisionFindings,
} from "../scripts/rebuild/lib/exit-decision-outcome";

// The Phase 1 exit compares the throwaway pane with the acceptance budgets
// and records the plan's stop rule as data (_docs/16-rebuild.md → Phase 1
// exit decision). The committed files must regenerate byte for byte, and the
// rule must never say continue while a comparable threshold fails, nor stop
// or continue while a row it needs is pending.

const root = process.cwd();
const committed = (path: string) => readFileSync(join(root, path), "utf8");
const comparisonData = readComparisonData(root);
const decisionData = readDecisionData(root);

/** A comparable pair with a measured reference: lower is better, threshold 100. */
function pair(id: string, paneValue: number, verdict: string): Row {
	return {
		budget: "BUD-x",
		comparable: true,
		direction: "lower",
		id,
		missing: [],
		operator_command: null,
		pane_runs: 5,
		pane_value: paneValue,
		reason: "fixture pair measured by the same method",
		stop_threshold: 100,
		subject: "budget",
		verdict,
	};
}

function pendingRow(id: string): Row {
	return {
		comparable: false,
		id,
		missing: [],
		operator_command: OPERATOR_COMMAND,
		reason: "fixture reference row that waits for the operator",
		subject: "budget",
		verdict: "pending-operator",
	};
}

const works: Row = { id: "PAN-a", state: "works" };
const partial: Row = { id: "PAN-b", state: "partial" };
const assignB: Row = { id: "CAP-b", pane: ["PAN-b partial"] };

function inputs(
	comparison: Row[],
	capabilities: Row[] = [works, partial],
): DecisionInputs {
	return { comparison, capabilities, assignments: [assignB] };
}

describe("committed files regenerate from their generators", () => {
	test("comparison rows and record", () => {
		const output = comparisonOutput(comparisonData);
		expect(
			comparisonFindings(
				comparisonData.pane,
				comparisonData.budgets,
				output.rows,
			),
		).toEqual([]);
		expect(output.rowsText).toBe(committed(PXD_ROWS));
		expect(output.recordText).toBe(committed(PXD_RECORD));
		const record = JSON.parse(committed(PXD_RECORD)) as { set_digest: string };
		expect(record.set_digest).toBe(sha256(committed(PXD_ROWS)));
	});

	test("decision record", () => {
		const text = decisionOutput(decisionData);
		expect(text).toBe(committed(DECISION_RECORD));
		expect(decisionFindings(JSON.parse(text), decisionData)).toEqual([]);
	});

	test("every pane measurement and every budget row has exactly one row", () => {
		const rows = comparisonOutput(comparisonData).rows;
		const budgets = rows
			.filter((row) => row.subject === "budget")
			.map((row) => row.budget);
		expect(budgets.sort()).toEqual(
			comparisonData.budgets.map((row) => row.id).sort(),
		);
		const pending = comparisonData.budgets.filter(
			(row) => row.status === "pending",
		);
		const pendingRows = rows.filter(
			(row) => row.verdict === "pending-operator",
		);
		expect(pendingRows.map((row) => row.budget).sort()).toEqual(
			pending.map((row) => row.id).sort(),
		);
		for (const row of pendingRows)
			expect(row.operator_command).toContain("83-budget-runtime.ts");
	});
});

describe("the stop rule", () => {
	test("a failing comparable threshold stops, a passing one continues", () => {
		expect(decide(inputs([pair("PXD-f", 150, "fails")])).outcome).toBe("stop");
		expect(decide(inputs([pair("PXD-w", 50, "within")])).outcome).toBe(
			"continue",
		);
	});

	test("negative control: continue while a comparable threshold fails is refused", () => {
		const data = inputs([
			pair("PXD-f", 150, "fails"),
			pair("PXD-w", 50, "within"),
		]);
		const problems = decisionFindings({ outcome: "continue" }, data).map(
			(f) => f.problem,
		);
		expect(problems).toContain(
			"continue while a comparable threshold fails: PXD-f",
		);
	});

	test("negative control: stop or continue while a row it needs is pending is refused", () => {
		const data = inputs([pair("PXD-f", 150, "fails"), pendingRow("PXD-p")]);
		expect(decide(data).outcome).toBe("undecided");
		expect(decide(data).stop_by).toEqual(["PXD-f"]);
		for (const outcome of ["stop", "continue"]) {
			const problems = decisionFindings({ outcome }, data).map(
				(f) => f.problem,
			);
			expect(problems).toContain(
				`${outcome} while a row it needs is pending: PXD-p`,
			);
		}
	});

	test("no comparable pair leaves the rule undecided and names the pane rows", () => {
		const paneRow: Row = {
			...pair("PXD-pane.x", 1, "not-comparable"),
			comparable: false,
			subject: "pane-measurement",
		};
		const decision = decide(inputs([paneRow]));
		expect(decision.outcome).toBe("undecided");
		expect(decision.undecided_by.flatMap((item) => item.rows)).toEqual([
			"PXD-pane.x",
		]);
	});

	test("a capability that does not work and has no assignment holds the rule", () => {
		const orphan: Row = { id: "PAN-c", state: "missing" };
		const decision = decide(
			inputs([pair("PXD-w", 50, "within")], [works, partial, orphan]),
		);
		expect(decision.outcome).toBe("undecided");
		expect(decision.undecided_by.flatMap((item) => item.rows)).toEqual([
			"PAN-c",
		]);
	});

	test("the committed record names every row that holds it", () => {
		const record = JSON.parse(committed(DECISION_RECORD)) as {
			outcome: string;
			undecided_by: { rows: string[] }[];
			capabilities: { counts: { works: number; not_working: number } };
		};
		const held = record.undecided_by.flatMap((item) => item.rows);
		const pending = decisionData.comparison
			.filter((row) => row.verdict === "pending-operator")
			.map((row) => String(row.id));
		for (const id of pending) expect(held).toContain(id);
		if (record.outcome !== "undecided") expect(pending).toEqual([]);
		expect(
			record.capabilities.counts.works + record.capabilities.counts.not_working,
		).toBe(decisionData.capabilities.length);
	});
});

describe("a PXD verdict follows from its values", () => {
	test("negative control: within whose pane value breaks the threshold fails", () => {
		expect(
			rowFindings(pair("PXD-x", 150, "within")).map((f) => f.problem),
		).toEqual(["within, but 150 is past the stop threshold 100"]);
		const higher = { ...pair("PXD-y", 50, "within"), direction: "higher" };
		expect(rowFindings(higher).map((f) => f.problem)).toEqual([
			"within, but 50 is past the stop threshold 100",
		]);
		expect(rowFindings(pair("PXD-z", 50, "within"))).toEqual([]);
	});

	test("negative control: fails whose value is inside the threshold fails", () => {
		expect(
			rowFindings(pair("PXD-x", 50, "fails")).map((f) => f.problem),
		).toEqual(["fails, but 50 is inside the stop threshold 100"]);
	});

	test("negative control: a verdict on fewer than five pane runs fails", () => {
		const row = { ...pair("PXD-x", 50, "within"), pane_runs: 1 };
		expect(rowFindings(row).map((f) => f.problem)).toEqual([
			"within on fewer than 5 pane runs",
		]);
	});

	test("a comparable pair is inconclusive until both sides have their facts", () => {
		const reference: Row = {
			id: "BUD-x",
			status: "measured",
			stop_threshold: 100,
			direction: "lower",
		};
		expect(
			comparableVerdict({ paneValue: 150, paneRuns: 5, reference }).verdict,
		).toBe("fails");
		expect(
			comparableVerdict({ paneValue: 50, paneRuns: 5, reference }).verdict,
		).toBe("within");
		const short = comparableVerdict({ paneValue: 50, paneRuns: 1, reference });
		expect(short).toEqual({
			verdict: "inconclusive",
			missing: ["1 pane run(s), fewer than 5"],
		});
		const pending = comparableVerdict({
			paneValue: 50,
			paneRuns: 5,
			reference: { ...reference, status: "pending", stop_threshold: null },
		});
		expect(pending.missing).toEqual([
			"BUD-x is pending",
			"BUD-x has no stop threshold",
		]);
	});

	test("negative control: a pane measurement or budget without a judgment fails", () => {
		const pane = structuredClone(comparisonData.pane) as {
			measurements: Record<string, unknown>;
		};
		pane.measurements.frames_per_second = 60;
		const budgets = [
			...comparisonData.budgets,
			{ id: "BUD-new", family: "gpu", status: "measured" },
		];
		const output = comparisonFindings(pane, budgets, []).map(
			(f) => `${f.where}: ${f.problem}`,
		);
		expect(output).toContain(
			"PXD-pane.frames-per-second: no comparability judgment",
		);
		expect(output).toContain("PXD-budget.new: no comparability judgment");
	});

	test("negative control: pending-operator without the command and inconclusive without the fact fail", () => {
		expect(
			rowFindings({ ...pendingRow("PXD-p"), operator_command: null }).map(
				(f) => f.problem,
			),
		).toEqual(["pending-operator without the operator's command"]);
		const inconclusive = { ...pair("PXD-i", 50, "inconclusive"), missing: [] };
		expect(rowFindings(inconclusive).map((f) => f.problem)).toEqual([
			"inconclusive without the missing fact",
		]);
	});
});

describe("privacy", () => {
	test("every file this slice commits holds no home path, temporary path, email or machine name", () => {
		const ctx = machinePrivacyContext();
		for (const path of [
			PXD_ROWS,
			PXD_RECORD,
			DECISION_RECORD,
			"scripts/rebuild/74-pane-budget-comparison.ts",
			"scripts/rebuild/75-phase1-decision.ts",
			"scripts/rebuild/lib/exit-decision.ts",
			"scripts/rebuild/lib/exit-decision-outcome.ts",
			"tests/214-rebuild-phase1-decision.test.ts",
		]) {
			expect(privacyFindings(committed(path), path, ctx)).toEqual([]);
		}
	});
});

// The owner-doc sentences the Phase 1 exit audit corrected stay pinned to the
// rebuild row or source that proves them, so they cannot drift again.
describe("owner docs agree with the tracked sources they describe", () => {
	const rowsOf = (file: string): Row[] =>
		committed(file)
			.split("\n")
			.filter((line) => line.length > 0)
			.map((line) => JSON.parse(line) as Row);
	// Number words up to the current count; a longer list fails below until
	// its word is added, so the check never passes on a missing word.
	const WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven"];
	const indent = (line: string) => line.length - line.trimStart().length;

	test("the patch sentences name the vacuous marker while the patch plan holds it", () => {
		// The marker is a line the unpatched target already holds in other
		// getters, so the already-applied check passes without the patch
		// (BDF-release.vacuous-patch-marker). The docs name the exception while
		// the plan keeps that marker, and drop it when the plan changes.
		const VACUOUS =
			"guard yen_config_get(config, &v, key, UInt(key.lengthOfBytes(using: .utf8))) else {";
		const plan = JSON.parse(
			committed("scripts/lib/overlay-patch-plan.json"),
		) as Record<string, { arguments?: string[] }>;
		const args = plan["undo-timeout-default-preservation"]?.arguments ?? [];
		const at = args.indexOf("--marker");
		const vacuous = at >= 0 && args[at + 1] === VACUOUS;
		const row = rowsOf("rebuild/rows/baseline-defects.jsonl").find(
			(r) => r.id === "BDF-release.vacuous-patch-marker",
		);
		expect(row, "the defect row of the reference").toBeDefined();
		for (const doc of ["_docs/01-architecture.md", "_docs/04-security.md"]) {
			const names = committed(doc).includes(
				"`BDF-release.vacuous-patch-marker`",
			);
			expect(names, `${doc} names the exception`).toBe(vacuous);
		}
	});

	test("the Quick Terminal menu matches the main menu source", () => {
		const lines = committed(
			"yen-terminal/overlays/macos/Sources/App/MainMenu.xib",
		).split("\n");
		const item = lines.findIndex((l) =>
			l.includes('<menuItem title="Quick Terminal'),
		);
		expect(item).toBeGreaterThan(0);
		// The enclosing menu is the nearest earlier submenu with a smaller indent.
		let menu = "";
		for (let i = item - 1; i >= 0 && menu === ""; i -= 1) {
			const open = /<menu key="submenu" title="([^"]+)"/.exec(lines[i] ?? "");
			if (open && indent(lines[i] ?? "") < indent(lines[item] ?? ""))
				menu = open[1] ?? "";
		}
		expect(menu.length).toBeGreaterThan(0);
		expect(committed("_docs/13-desktop-features.md")).toContain(
			`**Quick Terminal** (\`Ctrl + Backtick\` while YEN is active, shown in the ${menu} menu).`,
		);
	});

	test("the native helpers row names every folder a helper compiles from", () => {
		// Each helper's build.sh runs the shared build script, which also
		// compiles one shared source from its own folder.
		const helpers = readdirSync(root).filter((name) => {
			const build = join(root, name, "build.sh");
			return (
				name.startsWith("yen-") &&
				existsSync(build) &&
				readFileSync(build, "utf8").includes("scripts/lib/build-thumb.sh")
			);
		});
		const shared = /SHARED_SRC="\.\.\/([^/"]+)\//.exec(
			committed("scripts/lib/build-thumb.sh"),
		)?.[1];
		expect(helpers.length).toBeGreaterThan(0);
		expect(shared, "the shared source folder").toBeDefined();
		const line = committed("_docs/01-architecture.md")
			.split("\n")
			.find((l) => l.startsWith("| Native helpers |"));
		for (const folder of [...helpers, String(shared)])
			expect(line, folder).toContain(`\`${folder}/\``);
	});

	test("the disabled UI test count matches the rename step", () => {
		const cases = (
			committed("scripts/lib/overlay-phases/02-renames.sh").match(
				/^\s+"Ghostty[A-Za-z]+\.swift:test[A-Za-z]+"/gm,
			) ?? []
		).length;
		expect(cases).toBeGreaterThan(0);
		expect(WORDS[cases], `a number word for ${cases}`).toBeDefined();
		expect(committed("_docs/09-quality.md")).toContain(
			`renames ${WORDS[cases]} harness-measuring cases`,
		);
	});

	test("the finalize phase count matches the phase list", () => {
		const list = /FINALIZE_BUILD_PHASES=\(([^)]*)\)/.exec(
			committed("yen-terminal/customizations/finalize-build.sh"),
		)?.[1];
		const count = (list?.match(/"[^"]+\.sh"/g) ?? []).length;
		expect(count).toBeGreaterThan(0);
		expect(WORDS[count], `a number word for ${count}`).toBeDefined();
		expect(committed("_docs/05-infrastructure.md")).toContain(
			`\`finalize-build.sh\` sources ${WORDS[count]} ordered phases`,
		);
	});
});
