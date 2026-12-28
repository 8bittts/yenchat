import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

// `exit 0` looks the same from a gate that checked everything and from one that
// checked nothing. A gate therefore declares its units, accounts for each one,
// and ends with a RECEIPT line.

const scripts = join(import.meta.dir, "../scripts");
const dir = mkdtempSync(join(tmpdir(), "yen-gate-receipt-"));
mkdirSync(join(dir, "units"));
copyFileSync(
	join(scripts, "lib/gate-receipt.sh"),
	join(dir, "gate-receipt.sh"),
);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** A gate with these declared units that runs `body`. */
function gate(units: string | null, body: string) {
	const declared = join(dir, "units/fixture.units");
	rmSync(declared, { force: true });
	if (units !== null) writeFileSync(declared, units);
	const r = spawnSync(
		"/bin/bash",
		[
			"-c",
			`set -euo pipefail\nsource "$1"\ngate_begin fixture\n${body}`,
			"gate",
			join(dir, "gate-receipt.sh"),
		],
		{ encoding: "utf8" },
	);
	return { out: `${r.stdout}${r.stderr}`, status: r.status };
}

describe("a gate", () => {
	test.each([
		["with no declaration", null, "gate_end 0", "no unit declaration"],
		["that declares no unit", "# none\n", "gate_end 0", "declares zero units"],
		[
			"that forgets a unit",
			"alpha\nbeta\n",
			'gate_unit_ran alpha "scanned=4"\ngate_end 0',
			"without accounting for: beta",
		],
		[
			"that reports a unit twice",
			"alpha\n",
			'gate_unit_ran alpha "scanned=4"\ngate_unit_skipped alpha "absent"\ngate_end 0',
			"duplicate outcomes for: alpha",
		],
		[
			"that names an undeclared unit",
			"alpha\n",
			'gate_unit_ran gamma "scanned=1"\ngate_end 0',
			"not declared",
		],
		[
			"that measured 0",
			"alpha\n",
			'gate_unit_ran alpha "scanned=0"\ngate_end 0',
			"zero quantity",
		],
		[
			"that gives no measurement",
			"alpha\n",
			'gate_unit_ran alpha ""\ngate_end 0',
			"no evidence",
		],
		[
			"that gives no reason for a skip",
			"alpha\n",
			'gate_unit_skipped alpha ""\ngate_end 0',
			"SKIP with no reason",
		],
		[
			"that skipped every unit",
			"alpha\n",
			'gate_unit_skipped alpha "toolchain absent"\ngate_end 0',
			"ran zero units",
		],
		[
			"that stops before its receipt",
			"alpha\n",
			'echo "  all fine"\nexit 0',
			"aborted before emitting a RECEIPT",
		],
		["that a time limit ends", "alpha\n", "kill -TERM $$", "ended by SIGTERM"],
	])("%s fails", (_, units, body, reason) => {
		const { out, status } = gate(units, body);
		expect(out).toContain(reason);
		expect(out).not.toContain("result=PASS");
		expect(status).toBe(1);
	});

	test("that accounts for each unit passes, and its receipt is the last line", () => {
		// No finding is a result: "entries=3 findings=0" examined 3 things.
		const { out, status } = gate(
			"alpha\nbeta\n",
			'gate_unit_ran alpha "entries=3 findings=0"\ngate_unit_skipped beta "no go toolchain"\ngate_end 0',
		);
		expect(out.trim().split("\n")).toEqual([
			"RAN|alpha|entries=3 findings=0",
			"SKIP|beta|no go toolchain",
			"RECEIPT gate=fixture ran=1 skipped=1 declared=2 result=PASS",
		]);
		expect(status).toBe(0);
	});

	test("that finds a fault reports its units and keeps its exit code", () => {
		const { out, status } = gate(
			"alpha\n",
			'gate_unit_ran alpha "scanned=3"\ngate_end 1 2',
		);
		expect(out).toContain("RAN|alpha|scanned=3");
		expect(out).toContain("result=FAIL");
		expect(status).toBe(2);
	});

	test("that the operator turned off is DISABLED and not a pass", () => {
		const { out, status } = gate(
			"alpha\n",
			'gate_end_disabled "gate mode off"',
		);
		expect(out).toContain("result=DISABLED reason=gate mode off");
		expect(out).not.toContain("result=PASS");
		expect(status).toBe(0);
	});
});

/** The lines of a list without its comments. */
const entries = (path: string) =>
	readFileSync(join(scripts, path), "utf8")
		.split("\n")
		.map((l) => l.trim())
		.filter((l) => l && !l.startsWith("#"));

test("each gate of the roster declares its units and emits a receipt", () => {
	const roster = entries("lib/gate-roster.txt");
	expect(roster.length).toBeGreaterThan(10);
	const faults = roster.flatMap((gate) => {
		if (!existsSync(join(scripts, `${gate}.sh`))) return [`${gate}: no script`];
		const text = readFileSync(join(scripts, `${gate}.sh`), "utf8");
		const name = basename(gate);
		if (!text.includes("gate-receipt.sh") || !text.includes("gate_begin"))
			return text.includes(`RECEIPT gate=${name}`)
				? []
				: [`${gate}: no receipt`];
		// gate_end finds a declared unit that the script never reports.
		const declared = new Set(entries(`lib/units/${name}.units`));
		return [...text.matchAll(/gate_unit_(?:ran|skipped)\s+([a-z0-9-]+)/g)]
			.filter(([, unit]) => !declared.has(unit ?? ""))
			.map(([, unit]) => `${gate}: ${unit} is not declared`);
	});
	expect(faults).toEqual([]);
});
