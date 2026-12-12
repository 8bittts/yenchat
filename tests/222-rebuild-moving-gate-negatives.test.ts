// Every path gate that must move with the tracked host has a negative test
// (`_docs/16-rebuild.md` → Build responsibilities → Negative tests of
// moving gates). The harness runs the gate's own lines with the input
// present and absent; a run that contradicts the recorded behavior, a moving
// row left with no test and no reason, and a citation that no longer
// resolves each fail `47-path-gates.ts`, and so its `--check`.

import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "../scripts/rebuild/47-path-gates";
import type { Behavior } from "../scripts/rebuild/lib/duty-gate-rules";
import { type TestBlock, testBlocks } from "../scripts/rebuild/lib/duty-gates";
import {
	type NegativeInput,
	negatives,
	verdict,
} from "../scripts/rebuild/lib/duty-negative";
import {
	NEGATIVE_RULES,
	type NegativeRule,
} from "../scripts/rebuild/lib/duty-negative-rules";
import { runUnits } from "../scripts/rebuild/lib/duty-proof";
import {
	enclosingUnit,
	safeText,
	unitOf,
} from "../scripts/rebuild/lib/duty-unit";

const ROOT = join(import.meta.dir, "..");
const GATE = "scripts/fixture-gate.sh";

function input(
	line: number,
	predicate: string,
	behavior: Behavior,
	guard: string | null = null,
): NegativeInput {
	return {
		key: `k${line}`,
		file: GATE,
		line,
		predicate,
		behavior,
		guard,
		moving: true,
		nameMatch: null,
	};
}

function judge(
	text: string,
	inputs: NegativeInput[],
	rules: NegativeRule[] = [],
	blocks: TestBlock[] = [],
	texts = new Map<string, string>(),
) {
	const fatal: string[] = [];
	const read = (f: string) => (f === GATE ? text : null);
	const out = negatives(inputs, { read, blocks, texts, rules }, fatal);
	return { out, fatal };
}

describe("units are read from the gate file as written", () => {
	const lines = [
		'if [ ! -d "$APP" ]; then',
		'    fail "no app"',
		"else",
		'    if [ -f "$APP/x" ]; then',
		"        echo ok",
		"    fi",
		"fi",
		'[ -f "$A" ] && \\',
		'    [ -f "$B" ] && fail "both"',
	];

	test("an if header opens a block with each branch", () => {
		const u = unitOf(lines, 0);
		expect(u?.kind).toBe("if");
		expect(u?.end).toBe(6);
		expect(u?.branches.map((b) => b.cond)).toEqual(['[ ! -d "$APP" ]', null]);
	});

	test("a continuation line belongs to the statement that starts above it", () => {
		const u = unitOf(lines, 8);
		expect(u?.kind).toBe("statement");
		expect(u?.start).toBe(7);
	});

	test("a bare failure call resolves to the if that holds it", () => {
		expect(enclosingUnit(lines, 1)?.start).toBe(0);
	});
});

describe("only safe commands run", () => {
	test("tests, failure sinks and terminal output run", () => {
		expect(safeText('[ ! -f "$X" ] && fail "missing: $X"')).toBe(true);
		expect(safeText('echo "ERROR: gone" >&2\nexit 1')).toBe(true);
		expect(safeText('fail "Missing: $(echo "$t" | sed "s|$ROOT/||")"')).toBe(
			true,
		);
	});

	test("a negated command, a signer, an edit and arithmetic do not", () => {
		expect(safeText('if ! sign_with_retry "$BIN"; then')).toBe(false);
		expect(safeText('codesign --verify "$APP" || fail "bad"')).toBe(false);
		expect(safeText("sed -i '' 's/a/b/' \"$F\"")).toBe(false);
		expect(safeText("N=$((N + 1))")).toBe(false);
		expect(safeText('echo x > "$F"')).toBe(false);
	});

	// Each text hides a signer call from a check that pairs quotes by pattern.
	const HIDDEN = 'codesign --force --sign - "$APP"';

	test("an apostrophe inside a double-quoted message does not hide the command after it", () => {
		const text = `echo "can't read it"\n${HIDDEN}\nfail "don't know"`;
		expect(safeText(text)).toBe(false);
	});

	test("a lone ampersand ends a command", () => {
		expect(safeText(`echo started & ${HIDDEN}`)).toBe(false);
		expect(safeText('echo "ERROR: gone" >&2')).toBe(true);
		expect(safeText("command -v plutil &>/dev/null && echo yes")).toBe(true);
		expect(safeText('grep -q x "$F" >/dev/null 2>&1 || fail "no x"')).toBe(
			true,
		);
	});

	test("an escaped quote opens no string", () => {
		expect(safeText(`echo \\" ; ${HIDDEN} ; echo \\"`)).toBe(false);
		expect(safeText(`echo \\' ; ${HIDDEN} ; echo \\'`)).toBe(false);
	});

	test("a line that starts with a hash inside a string is not a comment", () => {
		expect(safeText(`echo "a\n#"; ${HIDDEN}; echo "\nb"`)).toBe(false);
		expect(safeText(`echo \${v/ #/x}; ${HIDDEN}`)).toBe(false);
		expect(safeText(`[ $# -gt 0 ] && ${HIDDEN}`)).toBe(false);
		expect(safeText(`# ${HIDDEN}\n[ -f "$X" ] || fail "missing"`)).toBe(true);
		expect(safeText(`[ -f "$X" ] || fail "missing" # ${HIDDEN}`)).toBe(true);
	});

	test("a quote inside a parameter expansion is refused", () => {
		expect(safeText(`echo "\${V:-"it's"}" ; ${HIDDEN} ; echo "isn't" ""`)).toBe(
			false,
		);
		expect(safeText('echo "${V:-"none"}"')).toBe(false);
		expect(safeText('echo "${V:-none}"')).toBe(true);
	});

	test("sed runs one substitution and writes no file", () => {
		expect(safeText(`sed -n 'w /tmp/out' "$F"`)).toBe(false);
		expect(safeText(`sed -i.bak 's/a/b/' "$F"`)).toBe(false);
		expect(safeText(`sed -ni 's/a/b/p' "$F"`)).toBe(false);
		expect(safeText(`sed 's|a|b|w out' "$F"`)).toBe(false);
		expect(safeText(`sed 's|a|b|;w out|' "$F"`)).toBe(false);
		expect(safeText('sed "s/$DIR//" "$F"')).toBe(false);
		expect(safeText('sed s/a/b/ "$F"')).toBe(false);
		expect(safeText(`sed 's|a|b|' -i.bak "$F"`)).toBe(false);
		expect(safeText(`sed -n 's|a|b|p' "$F"`)).toBe(true);
		expect(safeText('echo "$t" | sed "s|$ROOT/||"')).toBe(true);
	});
});

describe("a run decides the row's negative test", () => {
	test("a fails gate fails only with its input absent", () => {
		const text = '[ ! -f "$RES/bin/tool" ] && fail "tool not bundled"\n';
		const { out, fatal } = judge(text, [
			input(1, '[ ! -f "$RES/bin/tool" ] && fail "tool not bundled"', "fails"),
		]);
		expect(fatal).toEqual([]);
		expect(out.get("k1")?.negative_test_basis).toBe("executed");
		expect(out.get("k1")?.negative_run).toEqual({
			present: "passes",
			absent: "fails",
			guard: null,
		});
	});

	test("the same row fails the run when the gate loses its negation", () => {
		const text = '[ -f "$RES/bin/tool" ] && fail "tool not bundled"\n';
		const { out, fatal } = judge(text, [
			input(1, '[ -f "$RES/bin/tool" ] && fail "tool not bundled"', "fails"),
		]);
		expect(out.get("k1")?.negative_test).toBeNull();
		expect(fatal).toEqual([
			"k1|negative|recorded as fails, but present fails, absent passes",
		]);
	});

	test("a fails row whose gate only warns contradicts its record", () => {
		const text = 'if [ ! -f "$X" ]; then\n    echo "warning: no X"\nfi\n';
		const { out, fatal } = judge(text, [
			input(1, 'if [ ! -f "$X" ]; then', "fails"),
		]);
		expect(out.get("k1")?.negative_test).toBeNull();
		expect(fatal).toEqual([
			"k1|negative|recorded as fails, but present passes (branch none), absent passes (branch 0)",
		]);
	});

	test("a fails row whose gate fails both ways contradicts its record", () => {
		const text =
			'if [ -f "$X" ]; then\n    fail "X is here"\nelse\n    fail "X is gone"\nfi\n';
		const { out, fatal } = judge(text, [
			input(1, 'if [ -f "$X" ]; then', "fails"),
		]);
		expect(out.get("k1")?.negative_test).toBeNull();
		expect(fatal).toEqual([
			"k1|negative|recorded as fails, but present fails (branch 0), absent fails (branch else)",
		]);
	});

	test("a guarded row whose guard is not in the file gets no test", () => {
		const text = 'if [ -f "$CFG" ]; then\n    echo found\nfi\n';
		const { out } = judge(text, [
			input(1, 'if [ -f "$CFG" ]; then', "guarded", "no such guard line"),
		]);
		expect(out.get("k1")?.negative_test).toBeNull();
		expect(out.get("k1")?.negative_run?.guard).toBeNull();
	});

	test("an absence-required gate fails only with the path present", () => {
		const text = '[ -e "$RES/bin/gh" ] && fail "removed tool is back"\n';
		const { out } = judge(text, [
			input(
				1,
				'[ -e "$RES/bin/gh" ] && fail "removed tool is back"',
				"absence-required",
			),
		]);
		expect(out.get("k1")?.negative_test_basis).toBe("executed");
	});

	test("an if gate runs the branch the absent input selects", () => {
		const text =
			'if [ ! -d "$APP" ]; then\n    echo "ERROR: no app"\n    exit 1\nfi\n';
		const { out } = judge(text, [
			input(1, 'if [ ! -d "$APP" ]; then', "fails"),
		]);
		expect(out.get("k1")?.negative_run?.absent).toBe("fails (branch 0)");
		expect(out.get("k1")?.negative_run?.present).toBe("passes (branch none)");
	});

	test("an unsafe failing branch is not run and leaves the row open", () => {
		const text =
			'if [ -f "$P" ]; then\n    :\nelse\n    missing_target "$P"\nfi\n';
		const { out, fatal } = judge(text, [
			input(1, 'if [ -f "$P" ]; then', "fails"),
		]);
		expect(fatal).toEqual([]);
		expect(out.get("k1")?.negative_test).toBeNull();
		expect(out.get("k1")?.negative_run?.absent).toBe("branch else not run");
	});

	test("a guarded gate needs its guard to fail with the input absent", () => {
		const text = [
			'[ ! -f "$CFG" ] && fail "config missing"',
			'if [ -f "$CFG" ]; then',
			'    grep -q "key" "$CFG" || fail "key missing"',
			"fi",
		].join("\n");
		const held = judge(text, [
			input(2, 'if [ -f "$CFG" ]; then', "guarded", '[ ! -f "$CFG" ]'),
		]);
		expect(held.fatal).toEqual([]);
		expect(held.out.get("k2")?.negative_run?.guard).toBe(`${GATE}:1 fails`);
		const broken = judge(
			text.replace('[ ! -f "$CFG" ] && fail', '[ -f "$CFG" ] && fail'),
			[input(2, 'if [ -f "$CFG" ]; then', "guarded", '[ -f "$CFG" ] && fail')],
		);
		expect(broken.fatal[0]).toContain("k2|negative|recorded as guarded");
	});

	test("the harness runs no command outside its safe set", () => {
		const runs = runUnits([
			{
				key: "k",
				unit: unitOf(
					['if [ -f "$X" ]; then', '    touch "$X.done"', "fi"],
					0,
				) as NonNullable<ReturnType<typeof unitOf>>,
				states: ["present", "absent"],
			},
		]);
		expect(runs.get("k")).toEqual({
			present: { branch: "0", fails: null },
			absent: { branch: "none", fails: false },
		});
	});

	const statement = (text: string) => ({
		kind: "statement" as const,
		start: 0,
		end: 0,
		text,
		branches: [],
	});

	test("a unit finds no tool but the two the harness links", () => {
		const runs = runUnits([
			{ key: "grep", unit: statement("command -v grep"), states: ["present"] },
			{ key: "sed", unit: statement("command -v sed"), states: ["present"] },
			{
				key: "codesign",
				unit: statement("command -v codesign"),
				states: ["present"],
			},
			{ key: "rm", unit: statement("command -v rm"), states: ["present"] },
		]);
		expect(runs.get("grep")?.present?.fails).toBe(false);
		expect(runs.get("sed")?.present?.fails).toBe(false);
		expect(runs.get("codesign")?.present?.fails).toBe(true);
		expect(runs.get("rm")?.present?.fails).toBe(true);
	});

	test("a fixture path that climbs out of its scratch folder is not made", () => {
		const name = `pdg-escape-${process.pid}-${Date.now()}`;
		const escaped = join(tmpdir(), name);
		try {
			runUnits([
				{
					key: "k",
					unit: statement(
						`[ -f "$A/../../../../../${name}" ] || fail "missing"`,
					),
					states: ["present"],
				},
			]);
			expect(existsSync(escaped)).toBe(false);
		} finally {
			rmSync(escaped, { force: true });
		}
	});

	test("a unit that never ends is ended at its processor limit and fails the run", () => {
		const wait = statement('until [ -f "$READY" ]; do :; done');
		expect(safeText(wait.text)).toBe(true);
		expect(() =>
			runUnits([{ key: "k", unit: wait, states: ["absent"] }], 1),
		).toThrow("unit k absent was ended by signal 24");
	});

	test("verdicts follow the recorded behavior", () => {
		const fails = {
			present: { branch: null, fails: false },
			absent: { branch: null, fails: true },
		};
		expect(verdict("fails", fails, undefined)).toBe("holds");
		expect(verdict("absence-required", fails, undefined)).toBe("contradicts");
		expect(verdict("not-a-gate", fails, undefined)).toBe("contradicts");
	});
});

describe("authored citations and reasons", () => {
	const text =
		'if [ -f "$P" ]; then\n    :\nelse\n    missing_target "$P"\nfi\n';
	const row = input(1, 'if [ -f "$P" ]; then', "fails");
	const testFile = "tests/fixture.test.ts";
	const testText = `test("fixture-gate fails without P", () => {\n\trun("${GATE}");\n});\n`;
	const blocks = testBlocks(testFile, testText);
	const texts = new Map([[testFile, testText]]);

	test("a citation counts while its test exists and names the gate file", () => {
		const rule = {
			file: GATE,
			match: 'if [ -f "$P" ]; then',
			cite: `${testFile} :: fixture-gate fails without P`,
		};
		const { out, fatal } = judge(text, [row], [rule], blocks, texts);
		expect(fatal).toEqual([]);
		expect(out.get("k1")?.negative_test_basis).toBe("cited");
	});

	test("a renamed test or a test that stops naming the gate fails", () => {
		const renamed = {
			file: GATE,
			match: 'if [ -f "$P" ]; then',
			cite: `${testFile} :: another name`,
		};
		expect(judge(text, [row], [renamed], blocks, texts).fatal).toEqual([
			`k1|negative|cites ${testFile} :: another name, which is not a test`,
		]);
		const other = new Map([
			[testFile, testText.replace(GATE, "scripts/other.sh")],
		]);
		const cite = {
			file: GATE,
			match: 'if [ -f "$P" ]; then',
			cite: `${testFile} :: fixture-gate fails without P`,
		};
		expect(judge(text, [row], [cite], blocks, other).fatal[0]).toContain(
			"which no longer names",
		);
	});

	test("a rule that matches two open rows fails, so one reason cannot cover a file", () => {
		const two = `${text}if [ -f "$Q" ]; then\n    :\nelse\n    missing_target "$Q"\nfi\n`;
		const second = input(6, 'if [ -f "$Q" ]; then', "fails");
		const wide = { file: GATE, match: "if [ -f", reason: "x" };
		expect(judge(two, [row, second], [wide]).fatal).toContain(
			`negative-rule|${GATE}|matches 2 open rows, and a rule stands for one: if [ -f`,
		);
	});

	test("a rule that matches no open row fails", () => {
		const stray = { file: GATE, match: "no such line", reason: "x" };
		expect(judge(text, [row], [stray]).fatal).toEqual([
			`negative-rule|${GATE}|matches no open row: no such line`,
		]);
	});
});

describe("a test that only shares names with the gate", () => {
	const named = "tests/x.test.ts :: names the gate and the path";

	test("gives way to a run of the gate's own lines", () => {
		const line = '[ -f "$APP/x" ] || fail "no x"';
		const { out, fatal } = judge(line, [
			{ ...input(1, line, "fails"), nameMatch: named },
		]);
		expect(fatal).toEqual([]);
		expect(out.get("k1")?.negative_test_basis).toBe("executed");
	});

	test("is no negative test of a moving gate whose lines cannot run", () => {
		const line = 'codesign --verify "$APP/x" || fail "no x"';
		const gate = { ...input(1, line, "fails"), nameMatch: named };
		expect(judge(line, [gate]).out.get("k1")?.negative_test_basis).toBeNull();
		const still = judge(line, [{ ...gate, moving: false }]).out.get("k1");
		expect(still?.negative_test_basis).toBe("name-match");
	});

	test("a line that is only part of a command gets no run, and the others still run", () => {
		const text = [
			'done < <(find "$APP" -name x)',
			'[ -f "$APP/x" ] || fail "no x"',
		];
		const { out, fatal } = judge(text.join("\n"), [
			input(1, text[0] as string, "fails"),
			input(2, text[1] as string, "fails"),
		]);
		expect(fatal).toEqual([]);
		expect(out.get("k1")?.negative_test_basis).toBeNull();
		expect(out.get("k2")?.negative_test_basis).toBe("executed");
	});

	test("a run that contradicts the row fails, also beside a matching name", () => {
		const line = 'if [ ! -f "$APP/x" ]; then echo "no x"; fi';
		const { fatal } = judge(line, [
			{ ...input(1, line, "fails"), nameMatch: named },
		]);
		expect(fatal.join()).toContain("recorded as fails, but");
	});
});

describe("the committed generator", () => {
	const { rows, fatal, summary } = build(ROOT);

	test("leaves no moving gate without a test or a reason", () => {
		expect(fatal).toEqual([]);
		expect(summary.needs_negative_test).toBe(0);
		const moving = rows.filter(
			(r) => r.kind === "predicate" && !String(r.on_move).startsWith("Nothing"),
		);
		expect(moving.length).toBe(Number(summary.moving_gates));
		for (const r of moving)
			expect(
				r.negative_test !== null || r.no_test_reason !== null,
				String(r.id),
			).toBe(true);
	});

	test("fails when a moving row loses its authored test", () => {
		const [first, ...rest] = NEGATIVE_RULES;
		const lost = build(ROOT, rest);
		const id = rows.find(
			(r) =>
				r.file === first?.file &&
				String(r.predicate).includes(String(first?.match)),
		)?.id;
		expect(id).toBeDefined();
		expect(lost.fatal).toContain(
			`${id}|negative|the gate moves with its input and has no negative test and no recorded reason`,
		);
	}, 30_000);

	test("records no finding, and the App Intents checks are guarded by the branding gate", () => {
		expect(summary.findings).toBe(0);
		const intents = rows.filter(
			(r) =>
				r.file === "scripts/lib/build-release-phases/04-build.sh" &&
				/keybind_file|details_file/.test(String(r.predicate)),
		);
		expect(intents.map((r) => r.behavior)).toEqual(["guarded", "guarded"]);
		for (const r of intents)
			expect(String((r.negative_run as { guard: string }).guard)).toMatch(
				/^scripts\/04-verify-branding\.sh:\d+ fails$/,
			);
	});

	test("among tracked files, each branding anchor those guards read lives only in overlays", () => {
		for (const anchor of [
			"performAllowlistedControlAction",
			"requestIntentPermission(scope: .read)",
		]) {
			const res = spawnSync(
				"git",
				["grep", "-l", "-F", anchor, "--", "yen-terminal"],
				{
					cwd: ROOT,
					encoding: "utf8",
				},
			);
			expect(res.status).toBe(0);
			const files = res.stdout.trim().split("\n");
			expect(files.length).toBeGreaterThan(0);
			for (const f of files)
				expect(f.startsWith("yen-terminal/overlays/")).toBe(true);
		}
	});
});
