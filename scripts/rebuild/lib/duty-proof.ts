// Run a shell gate predicate against a scratch copy, once with its path
// present and once with it removed (`_docs/16-rebuild.md` → Build
// responsibilities). The predicate runs as written: its operand keeps its
// variable, and the variable or the working folder is set so the operand
// names the scratch path. A predicate that gives the same answer both times
// does not test that path. All cases run in one bash process.

import { spawnSync } from "node:child_process";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { type GateUnit, safeText } from "./duty-unit";

const OPERAND =
	/(?:\[\[?|\btest)\s+(!\s+)?-([edfxsLrwh])\s+("[^"]*"|'[^']*'|[^\s\]]+)/g;

export interface ProofCase {
	key: string;
	predicate: string;
	path: string;
}

export interface Plan {
	op: string;
	expr: string;
	/** Variable set to the scratch value, or null when the operand is a relative literal. */
	variable: string | null;
	/** Path relative to the scratch base: the variable's value or the working folder. */
	value: string;
}

function unquote(text: string): string {
	return text.replace(/^["']|["']$/g, "");
}

/** How to run the predicate against a scratch copy, or null when it cannot run alone. */
export function planProof(predicate: string, path: string): Plan | null {
	const ops = [...predicate.matchAll(OPERAND)];
	if (ops.length !== 1) return null;
	const [, neg, op, raw] = ops[0] as RegExpMatchArray;
	const operand = unquote(raw as string);
	const expr = `[ ${neg ? "! " : ""}-${op} ${raw} ]`;
	const v = /^\$\{?([A-Za-z_]\w*)\}?([^$]*)$/.exec(operand);
	if (v) {
		const rest = v[2] as string;
		if (!path.endsWith(rest)) return null;
		return {
			op: op as string,
			expr,
			variable: v[1] as string,
			value: path.slice(0, path.length - rest.length),
		};
	}
	if (operand.includes("$") || operand.startsWith("/")) return null;
	const rel = operand.replace(/^\.\//, "");
	if (path !== rel && !path.endsWith(`/${rel}`)) return null;
	return {
		op: op as string,
		expr,
		variable: null,
		value: path.slice(0, path.length - rel.length).replace(/\/$/, ""),
	};
}

function q(text: string): string {
	return `'${text.replace(/'/g, `'\\''`)}'`;
}

function materialize(base: string, path: string, op: string): void {
	const full = join(base, path);
	mkdirSync(join(full, ".."), { recursive: true });
	if (op === "d") mkdirSync(full, { recursive: true });
	else if (op === "L" || op === "h") symlinkSync(base, full);
	else {
		writeFileSync(full, "x\n");
		chmodSync(full, 0o755);
	}
}

export interface Proof {
	present: boolean;
	absent: boolean;
}

interface Planned {
	c: ProofCase;
	plan: Plan;
}

/** One subshell line per case and state; the present state gets its path made first. */
function proofScript(plans: Planned[], scratch: string): string {
	const script: string[] = [];
	for (const [i, { c, plan }] of plans.entries()) {
		for (const state of ["present", "absent"]) {
			const base = join(scratch, state, String(i));
			mkdirSync(base, { recursive: true });
			if (state === "present") materialize(base, c.path, plan.op);
			const cwd = plan.variable ? base : join(base, plan.value);
			mkdirSync(cwd, { recursive: true });
			const assign = plan.variable
				? `${plan.variable}=${q(join(base, plan.value))}; `
				: "";
			script.push(
				`( cd ${q(cwd)} && ${assign}if ${plan.expr}; then echo "${i} ${state} 1"; else echo "${i} ${state} 0"; fi )`,
			);
		}
	}
	return `${script.join("\n")}\n`;
}

/** Read `<case> <state> <0|1>` lines; a case without both answers fails the run. */
function proofAnswers(stdout: string, plans: Planned[]): Map<string, Proof> {
	const seen = new Map<string, Partial<Proof>>();
	for (const line of stdout.split("\n").filter(Boolean)) {
		const [i, state, v] = line.split(" ");
		const key = plans[Number(i)]?.c.key as string;
		seen.set(key, { ...seen.get(key), [state as keyof Proof]: v === "1" });
	}
	const out = new Map<string, Proof>();
	for (const [key, p] of seen)
		if (p.present !== undefined && p.absent !== undefined)
			out.set(key, { present: p.present, absent: p.absent });
	if (out.size !== plans.length)
		throw new Error(
			`proof script answered ${out.size} of ${plans.length} cases`,
		);
	return out;
}

/** Run every case twice in one bash process; a case that cannot run alone is left out. */
export function runProofs(cases: ProofCase[]): Map<string, Proof> {
	const plans = cases.flatMap((c) => {
		const plan = planProof(c.predicate, c.path);
		return plan ? [{ c, plan }] : [];
	});
	if (plans.length === 0) return new Map();
	const scratch = mkdtempSync(join(tmpdir(), "pdg-proof-"));
	try {
		const file = join(scratch, "proof.sh");
		writeFileSync(file, proofScript(plans, scratch));
		const res = spawnSync("bash", [file], { encoding: "utf8" });
		if (res.status !== 0) throw new Error(`proof script failed: ${res.stderr}`);
		return proofAnswers(res.stdout, plans);
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
}

// Units: the gate's own lines run against the same kind of scratch copy.
// A unit is the predicate's logical line or the `if` block it opens, read
// from the gate file (`duty-unit.ts`). Its conditions run as written; a
// branch body runs as written when every command in it is safe, otherwise
// a marker stands in for it. `fail` and `add_issue` are the failure sinks:
// the harness counts calls instead of the file's own accumulator, and an
// `exit` reports its code. A statement with no sink is judged by its status.

export type UnitState = "absent" | "present";

export interface UnitCase {
	key: string;
	unit: GateUnit;
	states: UnitState[];
}

export interface UnitOutcome {
	/** The branch taken (`0`, `1`, `else`, `none`), or null for a statement. */
	branch: string | null;
	/** True when the unit failed, null when the branch it took could not run. */
	fails: boolean | null;
}

export type UnitRun = Partial<Record<UnitState, UnitOutcome>>;

const COMPARE =
	/\[\s+"?\$\{?([A-Za-z_]\w*)\}?"?\s+(-eq|-ne|-gt|-ge|-lt|-le|=|==|!=)\s+"?([^"\s\]]*)"?\s+\]/g;
const EMPTY_TEST = /\[\s+(-n|-z)\s+"?\$\{?([A-Za-z_]\w*)\}?"?\s+\]/g;
const SINK = /\b(?:fail|add_issue|exit)\b|\b[A-Z_]*FAILED=1\b/;
const FLAG = /\b([A-Z_]*FAILED)=1\b/g;

function compareValue(op: string, lit: string): string {
	const n = Number(lit);
	if (op === "-gt" || op === "-ne") return String(n + 1);
	if (op === "-lt") return String(n - 1);
	if (op === "!=") return `not-${lit}`;
	return lit;
}

/** Values that make each non-path test in the conditions hold. */
function defaults(conds: string): Map<string, string> {
	const out = new Map<string, string>();
	for (const [, name, op, lit] of conds.matchAll(COMPARE))
		out.set(name as string, compareValue(op as string, lit as string));
	for (const [, op, name] of conds.matchAll(EMPTY_TEST))
		out.set(name as string, op === "-n" ? "x" : "");
	return out;
}

interface Fixture {
	vars: Map<string, string>;
	paths: Map<string, string>;
}

const VAR = /\$\{?([A-Za-z_]\w*)\}?/g;

/**
 * Name the variables of one operand and return the scratch path it tests,
 * or null for an absolute or partly unresolved literal. The operand's first
 * variable names a scratch folder; any other variable gets a fixed word.
 */
function operandPath(
	operand: string,
	vars: Map<string, string>,
	base: string,
): string | null {
	const lead = /^\$\{?([A-Za-z_]\w*)\}?/.exec(operand);
	for (const [, v] of operand.matchAll(VAR))
		if (!vars.has(v as string)) vars.set(v as string, `v${v}`);
	if (lead) {
		vars.set(lead[1] as string, join(base, "p", lead[1] as string));
		return operand.replace(VAR, (_, v: string) => vars.get(v) as string);
	}
	if (operand.startsWith("/") || operand.includes("$")) return null;
	return join(base, "cwd", operand);
}

/** True when `path` stays inside `base` once its parent steps are resolved. */
function inside(base: string, path: string): boolean {
	return resolve(path).startsWith(`${resolve(base)}/`);
}

/** Variables and paths for one state; a path that leaves `base` is not made. */
function fixture(conds: string, base: string): Fixture {
	const vars = defaults(conds);
	const paths = new Map<string, string>();
	for (const [, , op, raw] of conds.matchAll(OPERAND)) {
		const path = operandPath(unquote(raw as string), vars, base);
		if (path && inside(base, path) && paths.get(path) !== "d")
			paths.set(path, op as string);
	}
	return { vars, paths };
}

function makePath(path: string, op: string): void {
	if (op === "d") {
		mkdirSync(path, { recursive: true });
		return;
	}
	mkdirSync(join(path, ".."), { recursive: true });
	writeFileSync(path, "x\n");
	chmodSync(path, 0o755);
}

function condText(unit: GateUnit): string {
	return unit.kind === "if"
		? unit.branches.map((b) => b.cond ?? "").join("\n")
		: unit.text;
}

function branchText(unit: GateUnit): string {
	const parts: string[] = [];
	for (const [i, b] of unit.branches.entries()) {
		const label = b.cond === null ? "else" : String(i);
		const head =
			b.cond === null ? "else" : `${i === 0 ? "if" : "elif"} ${b.cond}; then`;
		const body = safeText(b.body) ? b.body.trim() || ":" : 'echo "@@UNSAFE"';
		parts.push(head, `echo "@@BRANCH ${label}"`, body);
	}
	if (!unit.branches.some((b) => b.cond === null))
		parts.push("else", 'echo "@@BRANCH none"');
	parts.push("fi");
	return parts.join("\n");
}

/** The unit as it runs, or null when a condition or the statement is unsafe. */
function runText(unit: GateUnit): string | null {
	if (unit.kind === "statement")
		return safeText(unit.text)
			? `for _pdg_i in 1; do\n${unit.text}\ndone\necho "@@STATUS $?"`
			: null;
	return unit.branches.every((b) => b.cond === null || safeText(b.cond))
		? branchText(unit)
		: null;
}

function caseScript(i: number, c: UnitCase, scratch: string): string[] {
	const body = runText(c.unit);
	if (body === null) return [];
	const all = [condText(c.unit), ...c.unit.branches.map((b) => b.body)].join(
		"\n",
	);
	const flags = [...new Set([...all.matchAll(FLAG)].map((m) => m[1]))];
	return c.states.flatMap((state) => {
		const base = join(scratch, String(i), state);
		const fx = fixture(condText(c.unit), base);
		mkdirSync(join(base, "cwd"), { recursive: true });
		if (state === "present")
			for (const [path, op] of fx.paths) makePath(path, op);
		const assign = [...fx.vars].map(([k, v]) => `${k}=${q(v)}`);
		return [
			`echo "@@CASE ${i} ${state}"`,
			"_pdg_unit() (",
			`cd ${q(join(base, "cwd"))} || builtin exit 97`,
			'fail() { echo "@@SINK"; }',
			'add_issue() { echo "@@SINK"; }',
			'exit() { echo "@@EXIT ${1:-0}"; builtin exit "${1:-0}"; }',
			...flags.map((f) => `${f}=0`),
			...assign,
			body,
			...flags.map((f) => `echo "@@FLAG \${${f}:-0}"`),
			")",
			"_pdg_unit 2>/dev/null",
			'echo "@@RC $?"',
		];
	});
}

interface Seen {
	branch: string | null;
	sinks: number;
	exit: number | null;
	flag: boolean;
	unsafe: boolean;
	status: number | null;
	rc: number | null;
}

function read(lines: string[]): Seen {
	const s: Seen = {
		branch: null,
		sinks: 0,
		exit: null,
		flag: false,
		unsafe: false,
		status: null,
		rc: null,
	};
	for (const line of lines) {
		const [tag, value = ""] = line.split(" ");
		if (tag === "@@BRANCH") s.branch = value;
		else if (tag === "@@SINK") s.sinks += 1;
		else if (tag === "@@EXIT") s.exit = Number(value);
		else if (tag === "@@FLAG") s.flag ||= value === "1";
		else if (tag === "@@UNSAFE") s.unsafe = true;
		else if (tag === "@@STATUS") s.status = Number(value);
		else if (tag === "@@RC") s.rc = Number(value);
	}
	return s;
}

function outcome(unit: GateUnit, s: Seen): UnitOutcome {
	const branch = unit.kind === "if" ? s.branch : null;
	if (s.unsafe) return { branch, fails: null };
	if (s.sinks > 0 || (s.exit ?? 0) !== 0 || s.flag)
		return { branch, fails: true };
	if (unit.kind === "statement" && !SINK.test(unit.text))
		return { branch, fails: (s.status ?? s.rc ?? 0) !== 0 };
	return { branch, fails: false };
}

/** What one state printed. A state with no status, or one a signal ended (the processor limit), fails the run. */
function finished(lines: string[], key: string, state: UnitState): Seen {
	const s = read(lines);
	if (s.rc === null) throw new Error(`unit ${key} ${state} printed no status`);
	if (s.rc > 128 && s.exit === null)
		throw new Error(`unit ${key} ${state} was ended by signal ${s.rc - 128}`);
	return s;
}

/** Group the script output by case and state. */
function outcomes(stdout: string, cases: UnitCase[]): Map<string, UnitRun> {
	const groups = new Map<string, string[]>();
	let current: string | null = null;
	for (const line of stdout.split("\n")) {
		const m = /^@@CASE (\d+) (\w+)$/.exec(line);
		if (m) {
			current = `${m[1]} ${m[2]}`;
			groups.set(current, []);
		} else if (current) groups.get(current)?.push(line);
	}
	const out = new Map<string, UnitRun>();
	for (const [i, c] of cases.entries()) {
		const run: UnitRun = {};
		for (const state of c.states) {
			const lines = groups.get(`${i} ${state}`);
			if (lines) run[state] = outcome(c.unit, finished(lines, c.key, state));
		}
		out.set(c.key, run);
	}
	return out;
}

const WALL_LIMIT_MS = 120_000;

/** The only programs a unit can start by name; every other name is not found. */
const TOOLS = ["/usr/bin/grep", "/usr/bin/sed"];

/** A folder that holds a link to each tool, for use as the whole PATH. */
function toolFolder(scratch: string): string {
	const bin = join(scratch, "bin");
	mkdirSync(bin);
	for (const tool of TOOLS) symlinkSync(tool, join(bin, basename(tool)));
	return bin;
}

/** Which texts are whole commands: bash reads each file and runs none (`-n`). */
function wholeCommands(texts: string[], scratch: string): boolean[] {
	const dir = join(scratch, "syntax");
	mkdirSync(dir);
	for (const [i, t] of texts.entries())
		writeFileSync(join(dir, String(i)), `${t}\n`);
	const res = spawnSync(
		"/bin/bash",
		[
			"-c",
			'for ((i = 0; i < $2; i++)); do /bin/bash -n "$1/$i" 2>/dev/null && echo "$i"; done; echo end',
			"syntax",
			dir,
			String(texts.length),
		],
		{ encoding: "utf8", env: { NODE_ENV: "production" } },
	);
	const lines = res.stdout.trim().split("\n");
	if (lines.pop() !== "end") throw new Error("the syntax pass did not finish");
	const whole = new Set(lines);
	return texts.map((_, i) => whole.has(String(i)));
}

/**
 * Run every unit in one bash process, each state in its own subshell and
 * scratch folder. A unit whose conditions are unsafe, or whose text is only
 * part of a command, gets an empty run. The
 * process finds only the linked tools. Each subshell may use `cpuSeconds` of
 * processor time; the system ends one that uses more, and the run then fails.
 * The wall-clock limit ends only the script itself, so it is the last resort.
 */
export function runUnits(
	cases: UnitCase[],
	cpuSeconds = 10,
): Map<string, UnitRun> {
	if (cases.length === 0) return new Map();
	const scratch = mkdtempSync(join(tmpdir(), "pdg-unit-"));
	try {
		const whole = wholeCommands(
			cases.map((c) => runText(c.unit) ?? ""),
			scratch,
		);
		const script = [
			`ulimit -t ${cpuSeconds}`,
			...cases.flatMap((c, i) => (whole[i] ? caseScript(i, c, scratch) : [])),
		];
		const file = join(scratch, "units.sh");
		writeFileSync(file, `${script.join("\n")}\n`);
		const res = spawnSync("/bin/bash", [file], {
			encoding: "utf8",
			env: { PATH: toolFolder(scratch), NODE_ENV: "production" },
			timeout: WALL_LIMIT_MS,
		});
		if (res.status !== 0)
			throw new Error(
				`unit script failed (${res.status ?? res.signal}): ${res.stderr}`,
			);
		return outcomes(res.stdout, cases);
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
}
