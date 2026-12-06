// String literals of a TypeScript test file, for the entry-point reference
// check (`_docs/16-rebuild.md` → Entry points). A cited flag or word counts as
// pinned by a test only when it is a whole token inside a literal the test
// passes or asserts; comments, regular expressions and the titles of `test`,
// `it` and `describe` calls never count.

const TITLE_CALL = /\b(?:test|it|describe)(?:\.[A-Za-z]+)?\s*\(\s*$/;
const REGEX_PREVIOUS =
	/(?:^|[(,=:[!&|?{};+\-*%<>~^]|\breturn|\btypeof|\bcase)\s*$/;
const ESCAPES: Record<string, string> = { n: " ", r: " ", t: " " };

interface Scan {
	text: string;
	index: number;
	code: string;
	literals: string[];
}

function readQuoted(scan: Scan, quote: string): string {
	let value = "";
	scan.index += 1;
	while (scan.index < scan.text.length && scan.text[scan.index] !== quote) {
		const char = scan.text[scan.index] ?? "";
		if (char === "\\") {
			const next = scan.text[scan.index + 1] ?? "";
			value += ESCAPES[next] ?? next;
			scan.index += 2;
			continue;
		}
		value += char;
		scan.index += 1;
	}
	scan.index += 1;
	return value;
}

function skipRegex(scan: Scan): void {
	let inClass = false;
	scan.index += 1;
	while (scan.index < scan.text.length) {
		const char = scan.text[scan.index];
		if (char === "\\") scan.index += 1;
		else if (char === "[") inClass = true;
		else if (char === "]") inClass = false;
		else if (char === "/" && !inClass) break;
		scan.index += 1;
	}
	scan.index += 1;
	while (/[a-z]/.test(scan.text[scan.index] ?? "")) scan.index += 1;
}

function skipComment(scan: Scan): boolean {
	const two = scan.text.slice(scan.index, scan.index + 2);
	if (two === "//") {
		const end = scan.text.indexOf("\n", scan.index);
		scan.index = end === -1 ? scan.text.length : end;
		return true;
	}
	if (two === "/*") {
		const end = scan.text.indexOf("*/", scan.index + 2);
		scan.index = end === -1 ? scan.text.length : end + 2;
		return true;
	}
	return false;
}

/** Push a literal unless it is the title of a test or describe call. */
function keep(scan: Scan, value: string, start: string): void {
	if (!TITLE_CALL.test(start)) scan.literals.push(value);
}

function readTemplate(scan: Scan): void {
	const start = scan.code;
	let value = "";
	scan.index += 1;
	while (scan.index < scan.text.length && scan.text[scan.index] !== "`") {
		const char = scan.text[scan.index] ?? "";
		if (char === "\\") {
			const next = scan.text[scan.index + 1] ?? "";
			value += ESCAPES[next] ?? next;
			scan.index += 2;
		} else if (char === "$" && scan.text[scan.index + 1] === "{") {
			scan.index += 2;
			scanCode(scan, "}");
			value += " ";
		} else {
			value += char;
			scan.index += 1;
		}
	}
	scan.index += 1;
	keep(scan, value, start);
	scan.code += "`";
}

function scanToken(scan: Scan): void {
	const char = scan.text[scan.index] ?? "";
	if (char === '"' || char === "'") {
		const start = scan.code;
		keep(scan, readQuoted(scan, char), start);
		scan.code += char;
	} else if (char === "`") {
		readTemplate(scan);
	} else if (char === "/" && !skipComment(scan)) {
		if (REGEX_PREVIOUS.test(scan.code)) skipRegex(scan);
		else {
			scan.code += char;
			scan.index += 1;
		}
	} else if (char !== "/") {
		scan.code = (scan.code + char).slice(-64);
		scan.index += 1;
	}
}

/** Scan code until the closing brace of a template expression, or the end. */
function scanCode(scan: Scan, until?: string): void {
	let depth = 0;
	while (scan.index < scan.text.length) {
		const char = scan.text[scan.index];
		if (until && char === "{") depth += 1;
		if (until && char === "}") {
			if (depth === 0) {
				scan.index += 1;
				return;
			}
			depth -= 1;
		}
		scanToken(scan);
	}
}

/** Every string and template literal of a source file, escapes decoded. */
export function stringLiterals(text: string): string[] {
	const scan: Scan = { text, index: 0, code: "", literals: [] };
	scanCode(scan);
	return scan.literals;
}

// A token ends at whitespace, a double quote or backtick, or the punctuation of
// argument lists and usage text. `=`, `:`, `/`, `'`, `.` and `\` do not end
// one, so `last=1`, `node:fs`, `a/b.ts`, `'js'` and an escaped `\n` never
// count as the words `last`, `node`, `a`, `js` and `n`.
const BOUNDARY = '\\s"`,|()<>\\[\\]{}';

function escapeRegex(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Whether a flag or word occurs as a whole token in one of the literals. */
export function mentions(literals: string[], name: string): boolean {
	const pattern = new RegExp(
		`(?:^|[${BOUNDARY}])${escapeRegex(name)}(?:$|[${BOUNDARY}])`,
	);
	return literals.some((literal) => pattern.test(literal));
}
