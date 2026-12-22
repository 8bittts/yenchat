// The Apple Events of a harness run, and the lint that each script passes
// before it is sent (`_docs/16-rebuild.md` → Run guards). Every script is one
// command to the app at the exact bundle path that the target guard checked. A
// name, a bundle identifier or a System Events process can reach the
// operator's own YEN (`_docs/05-infrastructure.md`).

export interface ScriptTarget {
	pid: number;
	/** The bundle path the target guard checked. */
	bundle: string;
}

const STRING = /"(?:[^"\\]|\\.)*"/g;

/** Outside a string: a second statement, a comment, a raw event, another address, or a verb that acts on the frontmost app. */
const REFUSED =
	/[\n\r\u2028\u2029¬«»#]|--|\(\*|\b(?:tell|app|applications?|process(?:es)?|me|my|launch|keystroke|key\s+(?:code|down|up)|click\s+at|(?:do\s+shell|run|load)\s+script|open\s+location)\b/gi;

/** Every reason the AppleScript text could reach anything but the guarded copy. */
export function lintScript(text: string, target: ScriptTarget): string[] {
	const start = `tell application "${target.bundle}" to if it is running then `;
	if (/["\\]/.test(target.bundle) || !text.startsWith(start))
		return [
			"is not a command to the guarded bundle through `if it is running then`",
		];
	const command = text.slice(start.length).replace(STRING, '""');
	if (command.trim() === "") return ["holds no command"];
	return [...command.matchAll(REFUSED)].map(
		([found]) => `uses ${JSON.stringify(found)}`,
	);
}

/** A command to the guarded bundle by its exact path. */
export function appCommandScript(
	target: ScriptTarget,
	command: string,
): string {
	const text = `tell application "${target.bundle}" to if it is running then ${command}`;
	const problems = lintScript(text, target);
	if (problems.length > 0)
		throw new Error(`refusing script: it ${problems.join("; ")}`);
	return text;
}

/**
 * Nine splits that turn one pane into 10. AppleScript counts a window's panes
 * from its split tree, left to right, so each split names the first of the
 * largest panes and no pane is smaller than a sixteenth of the window.
 */
export const SPLITS = [
	"split terminal 1 of window 1 direction right",
	"split terminal 1 of window 1 direction down",
	"split terminal 3 of window 1 direction down",
	"split terminal 1 of window 1 direction right",
	"split terminal 3 of window 1 direction right",
	"split terminal 5 of window 1 direction right",
	"split terminal 7 of window 1 direction right",
	"split terminal 1 of window 1 direction down",
	"split terminal 3 of window 1 direction down",
];

/**
 * A quit sent to the recorded pid with JavaScript for Automation
 * (`osascript -l JavaScript -e <text>`). `_docs/05-infrastructure.md` prefers
 * it to a quit by path when another session may run a copy with the same
 * identifier.
 */
export function jxaQuitScript({ pid }: ScriptTarget): string {
	if (!Number.isInteger(pid) || pid <= 0) throw new Error(`bad pid ${pid}`);
	return `Application(${pid}).quit()`;
}
