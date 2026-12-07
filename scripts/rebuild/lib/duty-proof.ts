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
import { join } from "node:path";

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
