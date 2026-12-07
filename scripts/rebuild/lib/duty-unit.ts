// The shell unit a gate predicate belongs to (`_docs/16-rebuild.md` → Build
// responsibilities): the logical line it sits on, or the `if` block it
// opens, read from the gate file as written. A unit is the text the
// negative-test harness runs; nothing in it is rewritten except that an
// unsafe branch body is replaced by a marker.

export interface Branch {
	/** The branch condition as written, or null for `else`. */
	cond: string | null;
	body: string;
}

export interface GateUnit {
	kind: "if" | "statement";
	/** 0-based first and last line. */
	start: number;
	end: number;
	/** The statement text, or the `if` header text. */
	text: string;
	branches: Branch[];
}

const continues = (line: string): boolean => /\\\s*$/.test(line);

/** The 0-based first line of the logical line holding `at`. */
export function logicalStart(lines: string[], at: number): number {
	let i = at;
	while (i > 0 && continues(lines[i - 1] as string)) i -= 1;
	return i;
}

function logicalEnd(lines: string[], at: number): number {
	let i = at;
	while (i < lines.length - 1 && continues(lines[i] as string)) i += 1;
	return i;
}

/** A shell `if` or `case` opener; `if (` is an awk statement inside a quoted program. */
const OPENS = /^\s*(?:if\s+[^(\s]|case\b)/;
const CLOSES = /^\s*(?:fi|esac)\b/;
const SPLIT = /^\s*(?:else|elif)\b/;
const HEADER = /^\s*if\s+([\s\S]*?);\s*then\s*$/;
const ELIF = /^\s*elif\s+([\s\S]*?);\s*then\s*$/;

function depthStep(line: string): number {
	if (OPENS.test(line) && !/\bfi\s*$/.test(line)) return 1;
	if (CLOSES.test(line)) return -1;
	return 0;
}

/** The branches of the `if` whose header ends on line `headerEnd`, or null when the block does not close. */
function ifBranches(
	lines: string[],
	cond: string,
	headerEnd: number,
): { branches: Branch[]; end: number } | null {
	const branches: Branch[] = [{ cond, body: "" }];
	let depth = 0;
	for (let i = headerEnd + 1; i < lines.length; i++) {
		const line = lines[i] as string;
		if (depth === 0 && CLOSES.test(line)) return { branches, end: i };
		if (depth === 0 && SPLIT.test(line)) {
			const elif = ELIF.exec(line);
			if (!elif && !/^\s*else\s*$/.test(line)) return null;
			branches.push({ cond: elif ? (elif[1] as string) : null, body: "" });
			continue;
		}
		depth += depthStep(line);
		const last = branches[branches.length - 1] as Branch;
		last.body += `${line}\n`;
	}
	return null;
}

function unitAt(lines: string[], start: number): GateUnit | null {
	const end = logicalEnd(lines, start);
	const text = lines.slice(start, end + 1).join("\n");
	const header = HEADER.exec(text);
	if (header) {
		const block = ifBranches(lines, header[1] as string, end);
		if (!block) return null;
		return {
			kind: "if",
			start,
			end: block.end,
			text,
			branches: block.branches,
		};
	}
	if (/^\s*(?:elif|else|fi|then|do|done|for|while|until|case)\b/.test(text))
		return null;
	return { kind: "statement", start, end, text: text.trim(), branches: [] };
}

/** The unit whose logical line holds line `at` (0-based), or null when it is not a plain statement or `if`. */
export function unitOf(lines: string[], at: number): GateUnit | null {
	return unitAt(lines, logicalStart(lines, at));
}

/**
 * Commands the harness lets a unit run: tests, the failure sinks, output to
 * the terminal and read-only text tools. Anything else (a signer, a copy, a
 * function the file defines elsewhere) keeps its branch from running.
 */
const SAFE = new Set([
	":",
	"[",
	"[[",
	"add_issue",
	"break",
	"command",
	"continue",
	"echo",
	"exit",
	"fail",
	"false",
	"grep",
	"local",
	"printf",
	"return",
	"sed",
	"test",
	"true",
]);

const KEYWORD = /^(?:if|then|else|elif|fi|do|done|while|until)$/;
const REDIRECT = /^(?:\d?>&\d|[\d&]?>\/dev\/null|>&2)$/;

/** The text of each `$( … )` in `text`, and `text` with each replaced by `X`. */
function substitutions(text: string): { inner: string[]; outer: string } {
	const inner: string[] = [];
	let outer = "";
	let i = 0;
	while (i < text.length) {
		if (text.startsWith("$((", i)) return { inner: ["(arith)"], outer };
		if (!text.startsWith("$(", i)) {
			outer += text.charAt(i);
			i += 1;
			continue;
		}
		let depth = 1;
		let j = i + 2;
		while (j < text.length && depth > 0) {
			if (text[j] === "(") depth += 1;
			if (text[j] === ")") depth -= 1;
			j += 1;
		}
		inner.push(text.slice(i + 2, j - 1));
		outer += "X";
		i = j;
	}
	return { inner, outer };
}

function segmentSafe(segment: string): boolean {
	const words = segment.trim().split(/\s+/).filter(Boolean);
	while (
		words.length > 0 &&
		(KEYWORD.test(words[0] as string) || words[0] === "!")
	)
		words.shift();
	while (words.length > 0 && /^[A-Za-z_]\w*=/.test(words[0] as string))
		words.shift();
	if (words.length === 0) return true;
	const cmd = words[0] as string;
	if (!SAFE.has(cmd)) return false;
	if (cmd === "sed" && words.includes("-i")) return false;
	if (cmd === "command" && words[1] !== "-v") return false;
	return words
		.slice(1)
		.every((w) => !/[<>]/.test(w) || REDIRECT.test(w) || w === "]");
}

/** True when every command in `text` is one the harness may run. */
export function safeText(text: string): boolean {
	if (text.includes("`") || text.includes("<<")) return false;
	const code = text
		.replace(/\\\n/g, " ")
		.split("\n")
		.filter((l) => !/^\s*#/.test(l))
		.join("\n");
	const { inner, outer } = substitutions(code);
	if (!inner.every((t) => t !== "(arith)" && safeText(t))) return false;
	const bare = outer.replace(/'[^']*'/g, "Q").replace(/"[^"]*"/g, "Q");
	if (bare.includes('"') || bare.includes("'")) return false;
	return bare.split(/&&|\|\||[;|\n{}()]/).every(segmentSafe);
}

/**
 * The unit a guard line belongs to: its own unit when it is an `if` or a
 * statement that tests or chains (`[ … ] && fail`, `grep … || add_issue`),
 * otherwise the innermost `if` block that holds it (a bare `fail` in a branch).
 */
export function enclosingUnit(lines: string[], at: number): GateUnit | null {
	const own = unitOf(lines, at);
	if (own && (own.kind === "if" || /\[|\btest\b|&&|\|\|/.test(own.text)))
		return own;
	for (let i = at - 1; i >= 0; i--) {
		if (!/^\s*if\b/.test(lines[i] as string)) continue;
		const u = unitAt(lines, logicalStart(lines, i));
		if (u && u.kind === "if" && u.end >= at) return u;
	}
	return null;
}
