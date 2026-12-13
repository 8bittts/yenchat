// The terminal-link facts of a runtime capture, read from the harness's
// `link-harness.txt` (`_docs/16-rebuild.md` → Captures).
//
// A click that misses the link also opens nothing, so a scenario that expects
// nothing to open counts only with a positive control on the same point in
// the same launch: the capture-off click is bracketed by the capture click
// that found the point and by a capture click on that point after it, and the
// mailto click follows an https click on that point in a new window of the
// same kind and the same grid. The off click runs with both preference keys absent, so the default
// comes from the app's behavior and not from a value the harness wrote.

type Json = Record<string, unknown>;

export function parseKeyValueTokens(text: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const line of text.split("\n")) {
		for (const token of line.trim().split(/\s+/)) {
			const at = token.indexOf("=");
			if (at > 0) out[token.slice(0, at)] = token.slice(at + 1);
		}
	}
	return out;
}

const POINT = /^\d+$/;
const GRID = /^\d+x\d+$/;

/** Two tokens that both hold a point index and are equal. */
function samePoint(t: Record<string, string>, a: string, b: string): boolean {
	const x = t[a];
	return x !== undefined && POINT.test(x) && x === t[b];
}

/** Two tokens that both hold a grid size and are equal. */
function sameGrid(t: Record<string, string>, a: string, b: string): boolean {
	const x = t[a];
	return x !== undefined && GRID.test(x) && x === t[b];
}

export function terminalLinkFacts(text: string): Json {
	if (!text.trim()) return { yen_terminal_link_harness_recorded: false };
	const t = parseKeyValueTokens(text);
	const is = (key: string, value: string) => t[key] === value;
	return {
		yen_terminal_link_harness_recorded: true,
		yen_terminal_link_defaults_off:
			is("defaults_capture", "absent") && is("defaults_split", "absent"),
		yen_terminal_link_off_window_closed: is("off_window", "closed"),
		yen_terminal_link_off_split_closed: is("off_split", "closed"),
		yen_terminal_link_capture_window_open: is("capture_window", "open"),
		yen_terminal_link_capture_split_closed: is("capture_split", "closed"),
		yen_terminal_link_split_both_open:
			is("split_window", "closed") && is("split_split", "open"),
		yen_terminal_link_mailto_window_closed: is("mailto_window", "closed"),
		yen_terminal_link_mailto_split_closed: is("mailto_split", "closed"),
		yen_terminal_link_off_positive_control:
			samePoint(t, "off_point", "capture_point") &&
			samePoint(t, "off_point", "off_control_point") &&
			sameGrid(t, "off_grid", "capture_grid") &&
			is("capture_window", "open") &&
			is("off_control_window", "open"),
		yen_terminal_link_mailto_positive_control:
			samePoint(t, "mailto_point", "mailto_control_point") &&
			sameGrid(t, "mailto_grid", "mailto_control_grid") &&
			is("mailto_control_window", "open"),
	};
}

/**
 * What the capture saw of the hand-offs, read from the harness's
 * `handoff.txt`. When a scheme's default handler already ran before the
 * clicks, the click reaches the operator's live app and the harness sees
 * nothing of it, so that scheme reads "not observed". Nothing here says
 * whether the browser or mail handler delivered anything.
 */
export function handoffFacts(text: string): Json {
	if (!text.trim()) return { yen_terminal_link_handoff_recorded: false };
	const t = parseKeyValueTokens(text);
	const count = Number(t.handoff_count ?? "0");
	const processes: { after: string; default_handler: boolean }[] = [];
	for (let i = 1; i <= count; i++)
		processes.push({
			after: t[`handoff_${i}_after`] ?? "unknown",
			default_handler: t[`handoff_${i}_default_handler`] === "1",
		});
	const seen = (scheme: "https" | "mailto", after: string) => {
		if (t[`${after}_clicked`] !== "1") return "not clicked";
		if (t[`${scheme}_handler_running_before`] !== "0") return "not observed";
		return processes.some((p) => p.after === after && p.default_handler)
			? "started the default handler"
			: "started no process";
	};
	return {
		yen_terminal_link_handoff_recorded: true,
		yen_terminal_link_https_handoff: seen("https", "off"),
		yen_terminal_link_mailto_handoff: seen("mailto", "mailto"),
		yen_terminal_link_handoff_processes: processes,
		yen_terminal_link_handoff_ended: Number(t.handoff_ended ?? "-1"),
		yen_terminal_link_handoff_stuck: Number(t.handoff_stuck ?? "-1"),
		yen_terminal_link_handoff_foreign_holders: Number(
			t.handoff_foreign_holders ?? "-1",
		),
	};
}

/**
 * Whether a capture runs the terminal-link phase and its hand-off clicks: only
 * the sessions-off zsh candidate capture, the one capture whose rows judge
 * them, so the other captures open no browser tab and start no mail handler.
 */
export function linkPhaseApplies(capture: {
	entryShell: string;
	persistentSessions: boolean;
	candidate: boolean;
}): boolean {
	return (
		capture.candidate &&
		!capture.persistentSessions &&
		capture.entryShell === "zsh"
	);
}

/** The link phase's run problems: each pair is a condition and its failure text. */
export function terminalLinkRunProblems(shell: Json): [boolean, string][] {
	if (shell.yen_terminal_link_harness_recorded !== true)
		return [[false, "the terminal link harness did not record results"]];
	return [
		[
			shell.yen_terminal_link_defaults_off === true,
			"terminal link defaults were not both off before the harness",
		],
		[
			shell.yen_terminal_link_off_window_closed === true &&
				shell.yen_terminal_link_off_split_closed === true,
			"cmd-click on the https link with capture off did not leave YEN browser surfaces closed",
		],
		[
			shell.yen_terminal_link_capture_window_open === true &&
				shell.yen_terminal_link_capture_split_closed === true,
			"cmd-click with capture on did not open the browser window only",
		],
		[
			shell.yen_terminal_link_split_both_open === true,
			"cmd-click with capture and split on did not open the browser split",
		],
		[
			shell.yen_terminal_link_mailto_window_closed === true &&
				shell.yen_terminal_link_mailto_split_closed === true,
			"cmd-click on mailto opened YEN browser surfaces",
		],
		[
			shell.yen_terminal_link_off_positive_control === true,
			"the capture-off click had no positive control on the same point",
		],
		[
			shell.yen_terminal_link_mailto_positive_control === true,
			"the mailto click had no positive control on the same point",
		],
		[
			shell.yen_terminal_link_handoff_recorded === true,
			"the harness did not record the hand-off processes",
		],
		[
			shell.yen_terminal_link_handoff_stuck === 0,
			"a hand-off process did not exit after SIGTERM",
		],
		[
			shell.yen_terminal_link_handoff_foreign_holders === 0,
			"a process the run does not own held files under the fixture home",
		],
	];
}
