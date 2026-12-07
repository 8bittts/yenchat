// Script text for Apple Events and Accessibility steps of a harness run, and
// the lint every such text passes before it is sent (`_docs/16-rebuild.md` →
// Run guards). `_docs/05-infrastructure.md` records that a System Events
// reference saved in a variable resolves again by the process name `yen` and
// reaches the installed app, and that `tell application id` reaches another
// session's copy. So each expression names `first process whose unix id is
// <pid>` itself, and an app-level command names the exact bundle path the
// target guard checked. The lint refuses every other form.

export interface ScriptTarget {
	pid: number;
	/** The bundle path the target guard checked; app-level tells may name only it. */
	bundle: string;
}

const PLACEHOLDER = "{process}";
const MARK = "\u0000target\u0000";

/** The one process form the harness uses, for the recorded pid. */
export function processRef(pid: number): string {
	if (!Number.isInteger(pid) || pid <= 0) throw new Error(`bad pid ${pid}`);
	return `(first process whose unix id is ${pid})`;
}

/** The length of the comment starting at `i`, or 0 when none starts there. */
function commentLength(text: string, i: number): number {
	const two = text.slice(i, i + 2);
	if (two === "(*") {
		const end = text.indexOf("*)", i + 2);
		return end < 0 ? text.length - i : end + 2 - i;
	}
	if (two === "--" || text[i] === "#") {
		const end = text.indexOf("\n", i);
		return end < 0 ? text.length - i : end - i;
	}
	return 0;
}

/** The text with comments blanked; string literals stay as written. */
function stripComments(text: string): string {
	let out = "";
	let inString = false;
	for (let i = 0; i < text.length; i += 1) {
		const c = text[i] as string;
		if (inString) {
			out += c;
			if (c === "\\") out += text[++i] ?? "";
			else if (c === '"') inString = false;
			continue;
		}
		const skip = commentLength(text, i);
		if (skip > 0) {
			out += " ";
			i += skip - 1;
			continue;
		}
		if (c === '"') inString = true;
		out += c;
	}
	return out;
}

const STRING = /"(?:[^"\\]|\\.)*"/g;

function applicationProblems(text: string, target: ScriptTarget): string[] {
	const problems: string[] = [];
	if (/\bapp(?:lication)?\s+id\b/i.test(text))
		problems.push("addresses an application by bundle identifier");
	for (const match of text.matchAll(
		/\bapp(?:lication)?\s+"((?:[^"\\]|\\.)*)"/gi,
	)) {
		const name = String(match[1]);
		if (name === "System Events" || name === target.bundle) continue;
		problems.push(
			name.startsWith("/")
				? `addresses the application at ${name}, not the guarded bundle`
				: `addresses the application "${name}" by name`,
		);
	}
	return problems;
}

function processProblems(
	text: string,
	target: ScriptTarget,
): {
	problems: string[];
	marked: string;
} {
	const problems: string[] = [];
	const form = /\(?\s*first\s+process\s+whose\s+unix\s+id\s+is\s+(\d+)\s*\)?/gi;
	const marked = text.replace(form, (_all, pid: string) => {
		if (Number(pid) !== target.pid)
			problems.push(`addresses pid ${pid}, not the target pid ${target.pid}`);
		return MARK;
	});
	const bare = marked.replace(STRING, '""');
	if (/\bprocess(?:es)?\b/i.test(bare))
		problems.push(
			"addresses a process by name or by a filter other than its unix id",
		);
	return { problems, marked: bare };
}

function referenceProblems(marked: string): string[] {
	const problems: string[] = [];
	const lines = marked.split("\n");
	if (/\ba\s+reference\s+to\b/i.test(marked))
		problems.push("stores a reference with `a reference to`");
	for (const line of lines) {
		if (!line.includes(MARK)) continue;
		if (/^\s*set\s+[A-Za-z_|][\w|]*\s+to\b/i.test(line))
			problems.push("stores a process reference in a variable with `set`");
		if (/^\s*copy\b.*\bto\s+[A-Za-z_|][\w|]*\s*$/i.test(line))
			problems.push("stores a process reference in a variable with `copy`");
		if (new RegExp(`^\\s*tell\\s+${MARK}`).test(line))
			problems.push(
				"tells a process reference as a block; name the process in each expression",
			);
	}
	return problems;
}

/** Every reason the AppleScript text could reach a process other than the target. */
export function lintScript(text: string, target: ScriptTarget): string[] {
	const code = stripComments(text);
	const { problems, marked } = processProblems(code, target);
	return [
		...applicationProblems(code, target),
		...problems,
		...referenceProblems(marked),
	];
}

/** Every reason a JavaScript for Automation text could reach another process. */
export function lintJxa(text: string, target: ScriptTarget): string[] {
	const problems: string[] = [];
	const calls = [...text.matchAll(/\bApplication\s*\(([^)]*)\)/g)];
	if (calls.length === 0) problems.push("names no Application(<pid>)");
	for (const call of calls) {
		const arg = String(call[1]).trim();
		if (arg !== String(target.pid))
			problems.push(`addresses Application(${arg}), not the target pid`);
	}
	return problems;
}

function mustLint(text: string, target: ScriptTarget): string {
	const problems = lintScript(text, target);
	if (problems.length > 0)
		throw new Error(`refusing script: ${problems.join("; ")}`);
	return text;
}

/**
 * A System Events script for the target pid. Each statement names the
 * process with `{process}`, which becomes `(first process whose unix id is
 * <pid>)` in that same expression.
 */
export function systemEventsScript(
	target: ScriptTarget,
	statements: string[],
): string {
	if (statements.length === 0) throw new Error("no statements");
	const body = statements.map((statement) => {
		if (!statement.includes(PLACEHOLDER))
			throw new Error(`statement names no ${PLACEHOLDER}: ${statement}`);
		if (/\n/.test(statement)) throw new Error("one statement per line");
		return `\t${statement.split(PLACEHOLDER).join(processRef(target.pid))}`;
	});
	return mustLint(
		['tell application "System Events"', ...body, "end tell"].join("\n"),
		target,
	);
}

const APP_COMMANDS = ["activate", "new window", "quit"] as const;
export type AppCommand = (typeof APP_COMMANDS)[number];

/** An app-level command to the guarded bundle by its exact path. */
export function appCommandScript(
	target: ScriptTarget,
	command: AppCommand,
): string {
	if (!APP_COMMANDS.includes(command))
		throw new Error(`unknown command ${command}`);
	if (target.bundle.includes('"'))
		throw new Error("a bundle path with a quote cannot be addressed");
	return mustLint(`tell application "${target.bundle}" to ${command}`, target);
}

/**
 * A quit sent to the recorded pid with JavaScript for Automation
 * (`osascript -l JavaScript -e <text>`). `_docs/05-infrastructure.md` prefers
 * it to a quit by path when another session may run a copy with the same
 * identifier.
 */
export function jxaQuitScript(target: ScriptTarget): string {
	const text = `Application(${target.pid}).quit()`;
	const problems = lintJxa(text, target);
	if (problems.length > 0)
		throw new Error(`refusing script: ${problems.join("; ")}`);
	return text;
}
