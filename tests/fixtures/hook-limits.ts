import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// A hook takes the file default that is in force when it is registered, and
// Bun's 5-second default otherwise, whatever limit the test itself has; when
// the limit ends, Bun kills a process the hook started. A hook that starts a
// process therefore needs its own limit, or a `setDefaultTimeout` or
// `createCliTemp()` call above it in the file. This module finds, by reading
// the source, every hook in a test file that starts a process, directly or
// through a named function, and has neither.
//
// What the reading cannot see: a process started through a module outside
// tests/fixtures, a function passed in as a value and called under another
// name, a hook registered by a helper rather than written in the file, a call
// made through a computed property, and a default set inside a function that
// runs later than its text position suggests. A name that a spawning function
// and a harmless one share counts as spawning, so the scan errs toward a limit.

// `exec(` after a dot is a regular expression's method, not child_process.
const SPAWN =
	/\b(?:spawnSync|spawn|execSync|execFileSync)\(|(?<![.\w])(?:execFile|exec)\(|Bun\.\$`/;
const HOOK = /\b(beforeEach|afterEach|beforeAll|afterAll)\(/g;
// A call, not an import: an import names the function without parentheses.
const FILE_DEFAULT = /\b(?:setDefaultTimeout|createCliTemp)\(/;
const CALL = /(\w+)\(/g;
const NOT_A_FUNCTION = new Set(["if", "for", "while", "switch", "catch"]);
const DEFINITION =
	/(?:function\s+(\w+)\s*\(|(?:const|let)\s+(\w+)\s*=\s*(?:async\s*)?(?:\([^)]*\)|\w+)\s*(?::[^=\n]+)?=>|^\s+(?:(?:async|private|static|override|public)\s+)*(\w+)\s*\([^)]*\)\s*(?::[^{\n]+)?\{)/gm;
const CLOSE: Record<string, string> = { "(": ")", "[": "]", "{": "}" };

function skipQuoted(text: string, at: number): number {
	const quote = text[at];
	let i = at + 1;
	while (i < text.length && text[i] !== quote) i += text[i] === "\\" ? 2 : 1;
	return i;
}

function skipComment(text: string, at: number): number {
	const end = text.indexOf("\n", at);
	return end < 0 ? text.length : end;
}

/** The index of the bracket that closes the one at `open`. */
export function closing(text: string, open: number): number {
	const stack: string[] = [];
	for (let i = open; i < text.length; i++) {
		const c = text[i] as string;
		if (c === '"' || c === "'" || c === "`") i = skipQuoted(text, i);
		else if (c === "/" && text[i + 1] === "/") i = skipComment(text, i);
		else if (CLOSE[c]) stack.push(CLOSE[c] as string);
		else if (c === stack.at(-1)) {
			stack.pop();
			if (stack.length === 0) return i;
		}
	}
	return text.length;
}

/** The body text of each named function, method or arrow in a source. */
export function definitions(text: string): Map<string, string> {
	const out = new Map<string, string>();
	for (const m of text.matchAll(DEFINITION)) {
		const name = m[1] ?? m[2] ?? m[3];
		if (!name || NOT_A_FUNCTION.has(name)) continue;
		const start = (m.index ?? 0) + m[0].length;
		const brace = text.indexOf("{", start - 1);
		const end = brace < 0 ? start : closing(text, brace);
		const line = text.indexOf("\n", start);
		const body = text.slice(start, Math.max(end + 1, line));
		out.set(name, `${out.get(name) ?? ""}${body}`);
	}
	return out;
}

function callsIn(text: string): string[] {
	return [...text.matchAll(CALL)].map((m) => m[1] as string);
}

/** The names among `defs` that start a process, directly or through each other or `known`. */
export function spawningNames(
	defs: Map<string, string>,
	known: ReadonlySet<string> = new Set(),
): Set<string> {
	const out = new Set<string>(known);
	let grew = true;
	while (grew) {
		grew = false;
		for (const [name, body] of defs) {
			if (out.has(name)) continue;
			if (SPAWN.test(body) || callsIn(body).some((c) => out.has(c))) {
				out.add(name);
				grew = true;
			}
		}
	}
	return out;
}

/** The text of a call's first argument and whether a second one follows. */
function hookArguments(args: string): { body: string; limited: boolean } {
	for (let i = 0; i < args.length; i++) {
		const c = args[i] as string;
		if (CLOSE[c]) i = closing(args, i);
		else if (c === '"' || c === "'" || c === "`") i = skipQuoted(args, i);
		else if (c === ",")
			return {
				body: args.slice(0, i),
				limited: args.slice(i + 1).trim().length > 0,
			};
	}
	return { body: args, limited: false };
}

export type UnlimitedHook = { line: number; hook: string };

/** Hooks in `text` that start a process, given the spawning names of the fixtures, and have no limit of their own or from a default above them. */
export function unlimitedSpawningHooks(
	text: string,
	fixtureNames: ReadonlySet<string>,
): UnlimitedHook[] {
	const names = spawningNames(definitions(text), fixtureNames);
	const defaultAt = text.search(FILE_DEFAULT);
	const out: UnlimitedHook[] = [];
	for (const m of text.matchAll(HOOK)) {
		if (defaultAt >= 0 && defaultAt < (m.index ?? 0)) continue;
		const open = (m.index ?? 0) + m[0].length - 1;
		const { body, limited } = hookArguments(
			text.slice(open + 1, closing(text, open)),
		);
		const named = /^\s*(\w+)\s*$/.exec(body)?.[1];
		const spawns =
			SPAWN.test(body) ||
			callsIn(body).some((c) => names.has(c)) ||
			(named !== undefined && names.has(named));
		if (spawns && !limited)
			out.push({
				line: text.slice(0, m.index).split("\n").length,
				hook: m[1] as string,
			});
	}
	return out;
}

/** The spawning names of every file in tests/fixtures, read as one set so a call across files counts. */
export function fixtureSpawningNames(testsDir: string): Set<string> {
	const dir = join(testsDir, "fixtures");
	const defs = new Map<string, string>();
	for (const file of readdirSync(dir).filter((f) => f.endsWith(".ts")))
		for (const [name, body] of definitions(
			readFileSync(join(dir, file), "utf8"),
		))
			defs.set(name, `${defs.get(name) ?? ""}${body}`);
	return spawningNames(defs);
}
