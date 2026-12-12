// Why the two VT cores differ on a replayed stream, and the host comparisons
// replay cannot settle (`_docs/16-rebuild.md` → VT core replay). Each cause
// names the streams and difference kinds it explains and a source: an
// upstream-vt row (VTC-*) or a host-side setting, and the number of
// differences it explains. 76-vt-replay.ts fails when a cause matches no
// observed difference or another number of them, so a stale cause cannot stay
// and a new difference cannot hide behind an old cause.

import type { Row } from "../../lib/rebuild-data";
import type { DifferenceKind } from "./replay-compare";

export interface Cause {
	id: string;
	streams: string[];
	kinds: DifferenceKind[];
	/** Only differences whose position matches. */
	where?: RegExp;
	/** How many differences of the committed run it explains; another count fails the generator. */
	differences: number;
	source: string;
	explanation: string;
	/** The one crash an exit difference must be: this core ends so, and the other core exits 0. A cause without it explains no exit difference. */
	crash?: { core: "reference" | "candidate"; exit: number; message: string };
}

export const CAUSES: Cause[] = [
	{
		id: "clear-while-command-runs",
		streams: ["clear-at-prompt"],
		kinds: [
			"scrollback",
			"row-count",
			"row-flags",
			"cell-text",
			"cell-attributes",
			"cell-missing",
		],
		differences: 44,
		source: "VTC-b3210e27a30e",
		explanation:
			"ED2 while a command's output runs (OSC 133;C) does not scroll the screen into scrollback in the reference; released 1.0.2 does, so the candidate keeps the erased screen as scrollback rows. The same stream at an idle prompt (clear-without-command) is equal.",
	},
	{
		id: "kitty-chunk-storage-limit",
		streams: ["kitty-storage-limit"],
		kinds: ["reply-changed", "reply-extra", "reply-missing", "kitty"],
		differences: 1,
		source: "VTC-7e87c995ddfc, VTC-dd63f6986ebf",
		explanation:
			"The reference checks every chunk of a chunked Kitty load against the storage limit and answers ENOMEM; released 1.0.2 checks only the finished load and answers EINVAL. A single-chunk load over the limit (the same stream) and a chunked load whose first chunk passes the limit (kitty-first-chunk-limit) get ENOMEM from both.",
	},
	{
		id: "reflow-moved-row-capacity",
		streams: ["reflow-grapheme-pages"],
		kinds: ["exit"],
		differences: 1,
		source: "VTC-9f5ca91112c9",
		explanation:
			"Widening joins a row of grapheme clusters at the end of one page with its continuation on the next, and the next cell's new link does not fit the destination page, so reflow moves the joined row to a new page. Released 1.0.2 sizes that page from the current source page, the row does not fit, and the library panics (unexpected copy row failure) at every chunking; the reference sizes it from the page the row left and keeps every cluster and the cell's link.",
		crash: {
			core: "candidate",
			exit: 133,
			message: "SIGTRAP: panic: unexpected copy row failure",
		},
	},
];

/** The upstream rows a cause names. */
export const causeRows = (cause: Cause): string[] =>
	cause.source.match(/VTC-[0-9a-f]{12}/g) ?? [];

function sourceProblem(
	cause: Cause,
	id: string,
	row: Row | undefined,
): string | null {
	if (!row)
		return `cause ${cause.id} names ${id}, which the upstream-vt set does not hold`;
	if (row.status === "pass" || row.status === "not-applicable")
		return `cause ${cause.id} shows a difference, and ${id} says ${row.status}`;
	if (!cause.crash) return null;
	const cites = (evidence: unknown) =>
		cause.streams.every((s) => String(evidence).includes(`(stream ${s})`));
	return row.status === "fail" &&
		cites(row.reference_evidence) &&
		cites(row.candidate_evidence)
		? null
		: `cause ${cause.id} is a crash, and ${id} is not a fail that cites stream ${cause.streams.join(", ")} on both sides`;
}

/** Each upstream row a cause names must say what the replay shows: never a pass, and for a crash a fail that cites the stream. */
export function causeSourceProblems(
	causes: Cause[],
	upstream: Row[],
): string[] {
	return causes.flatMap((cause) =>
		causeRows(cause).flatMap((id) => {
			const problem = sourceProblem(
				cause,
				id,
				upstream.find((r) => r.id === id),
			);
			return problem ? [problem] : [];
		}),
	);
}

const open = (
	id: string,
	comparison: string,
	fixture: string,
	expected: string,
	needs: string,
	check = "signed-app",
): Row => ({
	id: `VRO-${id}`,
	owner: "_docs/16-rebuild.md",
	evidence: "unverified",
	comparison,
	level: "host",
	fixture,
	expected,
	reference_evidence: null,
	candidate_evidence: null,
	check,
	status: "pending",
	result: null,
	needs,
});

/** The plan's host comparisons (`_docs/todos.md` → Direct `libghostty-vt` backend) that a headless replay cannot settle. */
export const OPEN_COMPARISONS: Row[] = [
	open(
		"captured-frames",
		"captured frames",
		"The 1.313 verify copy and the candidate app at one font, size and display scale, each pane fed the same replay streams",
		"The frames match, and the comparison fails when ligatures are disabled in one app",
		"A running candidate app beside the reference verify copy and a frame capture of each; no window may open on the operator's Mac, so it runs in the disposable guest or as an operator step.",
	),
	open(
		"key-matrix-host",
		"key matrix through the host",
		"The candidate app and the verify copy with two keyboard layouts, one dead-key sequence and one IME commit, recording the bytes that reach each pane's PTY",
		"Both apps write the same PTY bytes for every key, and the comparison fails when option-as-alt is flipped in one",
		"Posted key events and an input method in a running app; posting events on the operator's Mac is not allowed, so it runs in the disposable guest or by the operator. The encoder part is VRO-key-matrix-library.",
	),
	open(
		"synchronized-output-redraw",
		"synchronized-output redraw",
		"A full-screen program that redraws under mode 2026 in a pane of each app, with frames captured during the hold",
		"No frame shows a partial redraw, and the comparison fails when the render-hold callback is removed",
		"The candidate renderer acting on the render-hold callback; the library part (both cores report the hold) is VRO-synchronized-output-library.",
	),
	open(
		"password-prompt",
		"password prompt",
		"A password prompt (sudo or ssh) in a local pane and in a persistent pane of each app",
		"Both apps detect the prompt in both panes, and the check fails when the session's tty record is removed",
		"A running app with persistent sessions and the zmx tty record; it is a host feature outside the VT core.",
	),
	{
		...open(
			"app-stream-handler",
			"replies through the app's stream handler",
			"The 27 queries of scripts/rebuild/lib/app-replies.ts sent by a first-prompt zsh fragment in the pane shell of the 1.313 release in the guest (sessions off and on) and of the candidate app, recording the replies each pane's PTY receives",
			"The candidate app answers each query as the 1.313 app does, or each difference has a cause",
			"The 1.313 replies are recorded with sessions off and on and compared with the direct yen-vt pane (scripts/rebuild/96-app-replies.ts, AQR rows), which leaves no finding open. The candidate clean root's app answers all 27 queries as 1.313 does with sessions off and on (scripts/rebuild/49-candidate-parity.ts), but it still links the engine through YENKit, so the row needs the same probe once the tracked host adopts yen-vt.",
		),
		evidence: "executed",
		reference_evidence: "rebuild/vt-replies/comparison.json",
		candidate_evidence: "rebuild/build/candidate/parity.json",
	},
];
