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
/** A lone `&` ends a command; one in `>&2`, `2>&1` or `&>/dev/null` belongs to a redirect. */
const SEPARATOR = /&&|\|\||(?<![<>&])&(?![>&])|[;|\n{}()]/;
/** One substitution with exactly three delimiters and no flag that writes a file. */
const SED_SCRIPT = /^s([|#,:/])(?:(?!\1)[^\n])*\1(?:(?!\1)[^\n])*\1[gp0-9]*$/;
const OPEN = "";
const CLOSE = "";
const QUOTED = new RegExp(`^${OPEN}(\\d+)${CLOSE}$`);

/**
 * Shell text as bash reads it. `lists` holds the outer command list and the
 * list of each `$( … )`, with every quoted span replaced by a numbered mark
 * and every comment removed; `quoted` holds the raw text of each span.
 */
interface Scan {
	text: string;
	i: number;
	lists: string[];
	quoted: string[];
}

function mark(s: Scan, raw: string): string {
	return `${OPEN}${s.quoted.push(raw) - 1}${CLOSE}`;
}

/** The depth of open parameter expansions after the character at `s.i` of a double-quoted span. */
function braceStep(s: Scan, braces: number): number {
	if (s.text.startsWith("${", s.i)) return braces + 1;
	return s.text.charAt(s.i) === "}" && braces > 0 ? braces - 1 : braces;
}

/**
 * Read a double-quoted span from just past its opening quote, or null when
 * it cannot be read. A quote inside a parameter expansion nests in bash, so
 * a span that holds one is refused and not read as two spans.
 */
function scanDouble(s: Scan): string | null {
	const from = s.i;
	let braces = 0;
	while (s.i < s.text.length) {
		const c = s.text.charAt(s.i);
		if (c === '"' && braces === 0) {
			s.i += 1;
			return s.text.slice(from, s.i - 1);
		}
		if (refused(s, braces)) return null;
		if (s.text.startsWith("$(", s.i)) {
			s.i += 2;
			if (!scanList(s, true)) return null;
		} else {
			braces = braceStep(s, braces);
			s.i += c === "\\" ? 2 : 1;
		}
	}
	return null;
}

/** True at a character a double-quoted span may not hold: a quote inside a parameter expansion, or arithmetic. */
function refused(s: Scan, braces: number): boolean {
	const c = s.text.charAt(s.i);
	return (
		(braces > 0 && (c === '"' || c === "'")) || s.text.startsWith("$((", s.i)
	);
}

/** The index of the brace that closes a parameter expansion whose text starts at `from`, or -1 when it holds a quote, an escape or a substitution. */
function braceEnd(text: string, from: number): number {
	let depth = 1;
	for (let i = from; i < text.length; i++) {
		const c = text.charAt(i);
		if (/['"\\\n]/.test(c) || text.startsWith("$(", i)) return -1;
		if (c === "{") depth += 1;
		if (c === "}") depth -= 1;
		if (depth === 0) return i;
	}
	return -1;
}

/** Read a single-quoted span, a double-quoted span or a parameter expansion at `s.i`, or null when it cannot be read. */
function scanSpan(s: Scan): string | null {
	const c = s.text.charAt(s.i);
	if (c === '"') {
		s.i += 1;
		const raw = scanDouble(s);
		return raw === null ? null : mark(s, raw);
	}
	const end =
		c === "'" ? s.text.indexOf("'", s.i + 1) : braceEnd(s.text, s.i + 2);
	if (end < 0) return null;
	const raw = s.text.slice(s.i, end + 1);
	s.i = end + 1;
	return c === "'" ? mark(s, raw.slice(1, -1)) : raw;
}

/** Read one plain token at `s.i` into the text that stands for it, or null when it cannot be read. */
function scanToken(s: Scan, out: string): string | null {
	const c = s.text.charAt(s.i);
	const two = s.text.slice(s.i, s.i + 2);
	if (two === "$'" || two === '$"' || s.text.startsWith("$((", s.i))
		return null;
	if (c === "'" || c === '"' || two === "${") return scanSpan(s);
	if (two === "$(") {
		s.i += 2;
		return scanList(s, true) ? "X" : null;
	}
	if (c === "\\") {
		s.i += 2;
		return s.text.charAt(s.i - 1) === "\n" ? "" : "_";
	}
	if (c === "#" && /(?:^|\s)$/.test(out)) {
		const end = s.text.indexOf("\n", s.i);
		s.i = end < 0 ? s.text.length : end;
		return "";
	}
	s.i += 1;
	return c;
}

/**
 * Read a command list from `s.i` into a new entry of `s.lists`: to the end of
 * the text, or to the parenthesis that closes a `$(` when `nested`. False when
 * the text cannot be read: an unclosed quote or substitution, arithmetic, a
 * `$'…'` string, or a quote inside a parameter expansion.
 */
function scanList(s: Scan, nested: boolean): boolean {
	const slot = s.lists.push("") - 1;
	let out = "";
	let depth = 0;
	while (s.i < s.text.length) {
		const c = s.text.charAt(s.i);
		if (c === ")" && depth === 0) {
			s.i += 1;
			s.lists[slot] = out;
			return nested;
		}
		if (c === "(") depth += 1;
		if (c === ")") depth -= 1;
		const token = scanToken(s, out);
		if (token === null) return false;
		out += token;
	}
	s.lists[slot] = out;
	return !nested;
}

/** True for `sed` with one quoted substitution, no flag but `-n` and `-E`, and no way to write a file. */
function sedSafe(args: string[], quoted: string[]): boolean {
	const rest = args.filter((w) => w !== "-n" && w !== "-E");
	const script = quoted[Number(QUOTED.exec(rest[0] ?? "")?.[1] ?? -1)];
	if (script === undefined || rest.some((w) => w.startsWith("-"))) return false;
	const m = SED_SCRIPT.exec(script);
	return m !== null && !(m[1] === "/" && script.includes("$"));
}

function segmentSafe(segment: string, quoted: string[]): boolean {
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
	if (cmd === "command" && words[1] !== "-v") return false;
	const args = words.slice(1).filter((w) => !REDIRECT.test(w));
	if (args.some((w) => /[<>]/.test(w))) return false;
	return cmd !== "sed" || sedSafe(args, quoted);
}

/**
 * True when every command in `text` is one the harness may run. The text is
 * read with bash's quoting rules, so a command is judged where bash would
 * start one; a backtick, a here-document and text that cannot be read fail.
 */
export function safeText(text: string): boolean {
	if (/[`]|<</.test(text)) return false;
	const s: Scan = { text, i: 0, lists: [], quoted: [] };
	if (!scanList(s, false)) return false;
	return s.lists.every((list) =>
		list.split(SEPARATOR).every((segment) => segmentSafe(segment, s.quoted)),
	);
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
