// Find the shell branch a gate takes when its path is absent
// (`_docs/16-rebuild.md` → Build responsibilities). The executed proof gives
// the predicate's answer with the path removed; this reads which branch that
// answer selects: the rest of the line after `&&` or `||`, or the `then` or
// `else` block of an `if`. A row recorded as `fails` whose absent branch
// holds no failure is a gate that passes when its input is gone.

const FAILURE =
	/\b(?:exit [1-9]|return [1-9]|fail|die|add_issue|gate_end 1|missing_generated_target|require_generated_path|ERROR|FAIL|[A-Z_]*FAILED=1)\b/;

export type Connective = "and" | "if" | "or";

export function connective(predicate: string): Connective | null {
	if (/^\s*(?:el)?if\b.*;\s*then\b/.test(predicate)) return "if";
	const after = predicate.replace(/^.*?\]\]?/, "");
	if (/^\s*\|\|/.test(after)) return "or";
	if (/^\s*&&/.test(after)) return "and";
	return null;
}

const OPENS = /^\s*(?:if|case)\b/;
const CLOSES = /^\s*(?:fi|esac)\b/;
const SPLIT = /^\s*(?:else|elif)\b/;

/** The `then` block and the `else`/`elif` blocks of the `if` on line `at` (0-based). */
export function ifBlocks(
	lines: string[],
	at: number,
): { whenTrue: string; whenFalse: string } {
	const parts: string[][] = [[]];
	let depth = 0;
	for (let i = at + 1; i < lines.length; i++) {
		const line = lines[i] as string;
		if (depth === 0 && CLOSES.test(line)) break;
		if (depth === 0 && SPLIT.test(line)) {
			parts.push([line]);
			continue;
		}
		if (OPENS.test(line) && !/\bfi\s*$/.test(line)) depth += 1;
		if (CLOSES.test(line)) depth -= 1;
		parts[parts.length - 1]?.push(line);
	}
	return {
		whenTrue: (parts[0] ?? []).join("\n"),
		whenFalse: parts.slice(1).flat().join("\n"),
	};
}

/** The text that runs when the predicate gives `answer` with its path absent, or null. */
export function absentBranch(
	lines: string[],
	at: number,
	predicate: string,
	answer: boolean,
): string | null {
	const kind = connective(predicate);
	if (kind === null) return null;
	const rest = predicate.replace(/^.*?\]\]?\s*(?:\|\||&&)/, "");
	if (kind === "or") return answer ? "" : rest;
	if (kind === "and") return answer ? rest : "";
	const blocks = ifBlocks(lines, at);
	return answer ? blocks.whenTrue : blocks.whenFalse;
}

/** A `fails` row whose absent branch holds no failure; null when it does or cannot be read. */
export function branchFinding(branch: string | null): string | null {
	if (branch === null) return null;
	return FAILURE.test(branch)
		? null
		: "Recorded as fails, but the branch the gate takes with its path removed holds no failure.";
}
