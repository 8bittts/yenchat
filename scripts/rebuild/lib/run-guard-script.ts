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

/** The code with each string literal's content blanked, so indexes still line up. */
function maskStrings(code: string): string {
	return code.replace(
		STRING,
		(literal) => `"${"_".repeat(literal.length - 2)}"`,
	);
}

function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Commands that act on the frontmost app or leave the target: never sent by the harness. */
const GLOBAL_VERBS: [string, RegExp][] = [
	["keystroke", /\bkeystroke\b/i],
	["key code", /\bkey\s+code\b/i],
	["key down", /\bkey\s+down\b/i],
	["key up", /\bkey\s+up\b/i],
	["click at", /\bclick\s+at\b/i],
	["do shell script", /\bdo\s+shell\s+script\b/i],
	["run script", /\brun\s+script\b/i],
	["load script", /\bload\s+script\b/i],
	["open location", /\bopen\s+location\b/i],
	["launch", /\blaunch\b/i],
];

function verbProblems(masked: string): string[] {
	const problems = GLOBAL_VERBS.filter(([, pattern]) =>
		pattern.test(masked),
	).map(([verb]) => `uses the global verb \`${verb}\``);
	if (masked.includes("«")) problems.push("uses a raw Apple Event code");
	if (/\bme\b/i.test(masked)) problems.push("addresses `me`");
	return problems;
}

/** What one `app` or `application` token addresses, or null when it is allowed. */
function applicationToken(
	code: string,
	masked: string,
	at: number,
	length: number,
	target: ScriptTarget,
): string | null {
	if (/\bcurrent\s+$/i.test(masked.slice(0, at)))
		return "addresses `current application`";
	const rest = masked.slice(at + length);
	if (/^\s+process\b/i.test(rest)) return null;
	if (/^\s+id\b/i.test(rest))
		return "addresses an application by bundle identifier";
	const literal = /^\s+"/.exec(rest);
	if (!literal)
		return "addresses an application by a variable or an expression";
	const open = at + length + literal[0].length - 1;
	const name = (STRING.exec(code.slice(open)) ?? [""])[0].slice(1, -1);
	STRING.lastIndex = 0;
	if (name === "System Events" || name === target.bundle) return null;
	return name.startsWith("/")
		? `addresses the application at ${name}, not the guarded bundle`
		: `addresses the application "${name}" by name`;
}

/** Every application must be the literal "System Events" or the guarded bundle path. */
function applicationProblems(
	code: string,
	masked: string,
	target: ScriptTarget,
): string[] {
	const problems: string[] = [];
	for (const match of masked.matchAll(/\bapp(?:lication)?\b/gi)) {
		const problem = applicationToken(
			code,
			masked,
			match.index ?? 0,
			match[0].length,
			target,
		);
		if (problem) problems.push(problem);
	}
	return problems;
}

/** A tell names an application literal or the process form, and a path tell checks that the copy runs. */
function tellProblems(
	code: string,
	masked: string,
	target: ScriptTarget,
): string[] {
	const problems: string[] = [];
	for (const match of masked.matchAll(/\btell\s+/gi)) {
		if (/\bend\s+$/i.test(masked.slice(0, match.index ?? 0))) continue;
		const rest = masked.slice((match.index ?? 0) + match[0].length);
		if (/^(app(lication)?\s+"|\(?\s*first\s+process\b)/i.test(rest)) continue;
		problems.push(
			"tells something other than an application named by a literal",
		);
	}
	const path = new RegExp(
		`\\bapp(?:lication)?\\s+"${escapeRegExp(target.bundle)}"`,
		"gi",
	);
	const guarded = /^\s+to\s+if\s+it\s+is\s+running\s+then\s+\S/i;
	for (const match of code.matchAll(path)) {
		const at = match.index ?? 0;
		const told = /\btell\s+$/i.test(code.slice(0, at));
		if (!told || !guarded.test(code.slice(at + match[0].length)))
			problems.push("tells the guarded bundle without `if it is running then`");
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
	const masked = maskStrings(code);
	const { problems, marked } = processProblems(code, target);
	return [
		...applicationProblems(code, masked, target),
		...tellProblems(code, masked, target),
		...verbProblems(masked),
		...problems,
		...referenceProblems(marked),
	];
}

// `eval` and `Function` can assemble any other token from strings.
const JXA_ESCAPES = [
	"currentApplication",
	"doShellScript",
	"ObjC",
	"eval",
	"Function",
];

/**
 * Every reason a JavaScript for Automation text could reach another process:
 * each `Application` token must be exactly `Application(<target pid>)`.
 */
export function lintJxa(text: string, target: ScriptTarget): string[] {
	const problems: string[] = [];
	const tokens = [...text.matchAll(/\bApplication\b/g)];
	if (tokens.length === 0) problems.push("names no Application(<pid>)");
	for (const token of tokens) {
		const rest = text.slice((token.index ?? 0) + token[0].length);
		const call = /^\s*\(([^)]*)\)/.exec(rest);
		if (!call) problems.push("uses Application without the target pid");
		else if (String(call[1]).trim() !== String(target.pid))
			problems.push(
				`addresses Application(${String(call[1]).trim()}), not the target pid`,
			);
	}
	for (const name of JXA_ESCAPES)
		if (new RegExp(`\\b${name}\\b`).test(text))
			problems.push(`uses \`${name}\``);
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

/**
 * The app-level commands the harness sends to the guarded bundle. The
 * key sender and the splits are `83-app-runtime.ts`'s, through the app's own
 * scripting dictionary, not System Events.
 */
type SplitCommand =
	`split terminal ${number} of window 1 direction ${"right" | "down"}`;
export type AppCommand =
	| "activate"
	| "new window"
	| "quit"
	| 'send key "a" to terminal 1 of window 1'
	| SplitCommand;

/** Nine splits, each of a different pane, that turn one pane into 10. */
export const SPLITS = Array.from(
	{ length: 9 },
	(_, i): SplitCommand =>
		`split terminal ${i + 1} of window 1 direction ${i % 2 === 0 ? "right" : "down"}`,
);

const APP_COMMANDS: AppCommand[] = [
	"activate",
	"new window",
	"quit",
	'send key "a" to terminal 1 of window 1',
	...SPLITS,
];

/** An app-level command to the guarded bundle by its exact path. */
export function appCommandScript(
	target: ScriptTarget,
	command: AppCommand,
): string {
	if (!APP_COMMANDS.includes(command))
		throw new Error(`unknown command ${command}`);
	if (target.bundle.includes('"'))
		throw new Error("a bundle path with a quote cannot be addressed");
	return mustLint(
		`tell application "${target.bundle}" to if it is running then ${command}`,
		target,
	);
}

/** Count the guarded bundle's terminal windows through its own dictionary. */
export function appWindowCountScript(target: ScriptTarget): string {
	if (target.bundle.includes('"'))
		throw new Error("a bundle path with a quote cannot be addressed");
	return mustLint(
		`tell application "${target.bundle}" to if it is running then count windows`,
		target,
	);
}

/** Focus the first terminal surface through the guarded bundle's dictionary. */
export function appTerminalFocusScript(target: ScriptTarget): string {
	if (target.bundle.includes('"'))
		throw new Error("a bundle path with a quote cannot be addressed");
	return mustLint(
		`tell application "${target.bundle}" to if it is running then focus terminal 1 of window 1`,
		target,
	);
}

/** Paste text into terminal 1 through the guarded bundle's dictionary. */
export function appTerminalInputTextScript(
	target: ScriptTarget,
	text: string,
): string {
	if (target.bundle.includes('"'))
		throw new Error("a bundle path with a quote cannot be addressed");
	const escaped = text.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
	return mustLint(
		`tell application "${target.bundle}" to if it is running then input text "${escaped}" to terminal 1 of window 1`,
		target,
	);
}

/**
 * Cmd-click a point of terminal 1 with upstream commands only: `send mouse
 * position`, then `send mouse button` press and release. `x` and `y` are
 * points in the terminal view, as the engine's mouse events use.
 */
export function appTerminalLinkClickScripts(
	target: ScriptTarget,
	x: number,
	y: number,
	command: boolean,
): [string, string, string] {
	if (target.bundle.includes('"'))
		throw new Error("a bundle path with a quote cannot be addressed");
	for (const [name, value] of [
		["x", x],
		["y", y],
	] as const) {
		if (!Number.isInteger(value) || value < 0 || value > 4096)
			throw new Error(`bad link click ${name} ${value}`);
	}
	const mods = command ? ' modifiers "command"' : "";
	const dest = "terminal 1 of window 1";
	const prefix = `tell application "${target.bundle}" to if it is running then `;
	return [
		mustLint(
			`${prefix}send mouse position x ${x} y ${y}${mods} to ${dest}`,
			target,
		),
		mustLint(
			`${prefix}send mouse button left button action press${mods} to ${dest}`,
			target,
		),
		mustLint(
			`${prefix}send mouse button left button action release${mods} to ${dest}`,
			target,
		),
	];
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
