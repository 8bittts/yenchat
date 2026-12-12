// The wiring ledger of the direct VT pane (`_docs/16-rebuild.md` → Direct VT
// pane → Wiring ledger): one authored entry per requirement sentence of the
// two pane items of the direct backend entry in `_docs/todos.md`, the real pane's
// state for each pane capability the throwaway pane did not make work, and
// which adapter operations the package provides. 95-vt-pane-ledger.ts turns
// this into the VTP rows and the adapter coverage record; tests/217 checks
// the rules offline.

import { directBackendEntry } from "./direct-backend-plan";

export const TODOS_FILE = "_docs/todos.md";
export const VTP_ROWS = "rebuild/rows/vt-pane-wiring.jsonl";
export const IDENTITY_SOURCE = "yen-vt/Sources/YenVT/Identity.swift";

/** The two plan items whose sentences are requirements of this slice. */
export const PLAN_ITEMS = [
	"Build one real interactive pane using the pinned public library.",
	"Wire that pane as the released guides describe, and port no engine-internal pattern where the library documents one.",
];

export type VtpState =
	| "proven"
	| "partial"
	| "not-done"
	| "needs-window"
	| "needs-person";

/**
 * A check is a Swift Testing function in yen-vt, or `ts:<name>` for an
 * offline check in tests/217-rebuild-vt-pane.test.ts.
 */
export interface Requirement {
	sentence: string;
	group: string;
	state: VtpState;
	checks: string[];
	negative_controls: string[];
	/** What is not proven and why; empty only for a proven row. */
	gap: string;
	/** The run that would prove the gap; empty only for a proven row. */
	proving_run: string;
}

export const REQUIREMENTS: Requirement[] = [
	{
		sentence: PLAN_ITEMS[0] as string,
		group: "pane",
		state: "partial",
		checks: [
			"linkedLibraryIsThePinnedRelease",
			"typedLineRuns",
			"shellOutputIsDrawn",
			"keyDownReachesThePty",
		],
		negative_controls: ["negativeControlChangedCellIsCaught"],
		gap: "The pane runs a real shell on a real PTY and draws offscreen here; the direct app showed it in a guest window driven by its own self-test (rebuild/vt-direct/guest-run.json), and no person typed into it.",
		proving_run:
			"The tracked host adds yen-vt, shows one PaneView in a window on a test Mac, and a person types a command and reads its output.",
	},
	{
		sentence:
			"Feed PTY output into VT, read render state and damage, draw to a native surface, and send encoded input and terminal replies back to the PTY.",
		group: "pane",
		state: "proven",
		checks: [
			"shellOutputIsDrawn",
			"rowCacheFollowsDirtyRows",
			"refreshDrawsIntoTheLayer",
			"keyDownReachesThePty",
			"primaryDeviceAttributesWithClipboard",
		],
		negative_controls: [
			"negativeControlChangedCellIsCaught",
			"negativeControlLibraryDefaultsDiffer",
		],
		gap: "",
		proving_run: "",
	},
	{
		sentence:
			"Cover local process launch, environment, resize, backpressure, signals, exit and teardown.",
		group: "pane",
		state: "proven",
		checks: [
			"environmentIsExactlyWhatThePaneGives",
			"workingDirectory",
			"resizeReachesTheChild",
			"readerStopsWhileTheTerminalIsBusy",
			"signalReachesOnlyTheRecordedChild",
			"interruptFromTheKeyboardReachesTheForegroundJob",
			"exitStatusIsReported",
			"outputEndsAfterExit",
			"teardownReapsTheChild",
			"teardownKillsAChildThatIgnoresHangup",
			"nothingIsReadBeforeTheReaderStarts",
			"descriptorStaysOpenWhileTheReaderIsInItsHandler",
			"callbackContextLivesAsLongAsTheTerminal",
			"forceClosingAFloodingPaneThenDroppingIt",
			"ts:strictRuns",
		],
		negative_controls: ["negativeControlClosingAMonitoredDescriptorTraps"],
		gap: "",
		proving_run: "",
	},
	{
		sentence:
			"Keep parser, cell state, scrollback and protocol encoding in libghostty.",
		group: "pane",
		state: "proven",
		checks: [
			"ts:ownParserFindings",
			"wideAndCombiningCellsComeFromTheLibrary",
			"limitsAreSetExplicitly",
			"encoderFollowsTerminalModes",
		],
		negative_controls: ["ts:ownParserFindings"],
		gap: "",
		proving_run: "",
	},
	{
		sentence: PLAN_ITEMS[1] as string,
		group: "pane",
		state: "partial",
		checks: ["ts:effectFindings", "ts:uncheckedResultFindings"],
		negative_controls: ["ts:effectFindings", "ts:uncheckedResultFindings"],
		gap: "Each guide rule below is its own row; this row is partial while any of them is, and the paste and selection row needs a person and the memory budget row needs the budget's own measurement.",
		proving_run: "Close the partial rows below.",
	},
	{
		sentence:
			"**Threads and results.** Serialize every call on one terminal handle, because the library creates no threads and does not detect a concurrent call; check every `GhosttyResult`.",
		group: "threads-results",
		state: "proven",
		checks: [
			"offQueueCallIsRefused",
			"concurrentUseFromManyThreads",
			"ts:uncheckedResultFindings",
			"ts:sanitizerRun",
		],
		negative_controls: [
			"negativeControlBypassingTheQueueRaces",
			"ts:uncheckedResultFindings",
		],
		gap: "",
		proving_run: "",
	},
	{
		sentence:
			"**Replies and effects.** Register the pty write callback first, then one callback or a recorded off decision for every effect, because an unregistered query gets no answer.",
		group: "replies-effects",
		state: "proven",
		checks: [
			"ts:effectFindings",
			"primaryDeviceAttributesWithClipboard",
			"programStatusIsSilent",
		],
		negative_controls: [
			"ts:effectFindings",
			"negativeControlLibraryDefaultsDiffer",
		],
		gap: "",
		proving_run: "",
	},
	{
		sentence:
			"A callback runs inside the write call on the calling thread: never write to the same terminal from one, never block, copy borrowed data, and move UI work to the main actor.",
		group: "replies-effects",
		state: "proven",
		checks: [
			"eventsArrive",
			"clipboardReadReachesPty",
			"clipboardAnswersFromTheStoredDecision",
			"clipboardAnswersWhileTheHostIsBusy",
			"clipboardHostWorkRunsOnTheMainQueue",
			"offQueueCallIsRefused",
		],
		negative_controls: [
			"negativeControlClipboardWaitingForTheHostIsCaught",
			"negativeControlCallbackWritingToItsTerminalIsCaught",
		],
		gap: "",
		proving_run: "",
	},
	{
		sentence:
			"Set the XTVERSION, device-attribute and terminfo answers to the Phase 1 identity rows, because the library defaults differ.",
		group: "replies-effects",
		state: "proven",
		checks: [
			"xtversion",
			"primaryDeviceAttributesWithClipboard",
			"primaryDeviceAttributesWithoutClipboard",
			"secondaryDeviceAttributes",
			"childEnvironmentIdentity",
			"ts:identityFindings",
		],
		negative_controls: [
			"negativeControlLibraryDefaultsDiffer",
			"ts:identityFindings",
		],
		gap: "",
		proving_run: "",
	},
	{
		sentence:
			"**Rendering.** Draw from a render state in the order update, draw, clean.",
		group: "rendering",
		state: "proven",
		checks: ["rowCacheFollowsDirtyRows", "shellOutputIsDrawn"],
		negative_controls: ["negativeControlChangedCellIsCaught"],
		gap: "",
		proving_run: "",
	},
	{
		sentence:
			"Hold the terminal lock only for `ghostty_render_state_begin_update()`, and call `ghostty_render_state_end_update()` outside it.",
		group: "rendering",
		state: "proven",
		checks: [
			"renderStateCallsRunOnTheirExecutors",
			"concurrentUseFromManyThreads",
		],
		negative_controls: ["negativeControlEndUpdateOnTheQueueIsCaught"],
		gap: "",
		proving_run: "",
	},
	{
		sentence:
			"Honor synchronized output through the render-hold callback with a host timeout, not by polling the mode.",
		group: "rendering",
		state: "proven",
		checks: ["holdKeepsThePreviousFrame", "holdTimesOut"],
		negative_controls: ["negativeControlNoCallbackShowsHalfFrame"],
		gap: "",
		proving_run: "",
	},
	{
		sentence:
			"Key the shaped-text cache on row identity and dirty flags, and the texture cache on image generation.",
		group: "rendering",
		state: "proven",
		checks: [
			"rowCacheFollowsDirtyRows",
			"unchangedRowsAreNotShapedAgain",
			"cachedDrawingEqualsAFreshDrawing",
			"unchangedImageIsNotCopiedAgain",
			"sharedDrawerDrawsEachPanesOwnImage",
		],
		negative_controls: ["negativeControlUncachedDrawerShapesEveryRow"],
		gap: "",
		proving_run: "",
	},
	{
		sentence:
			"Read image placements from the render state only, and install the PNG decoder once at startup before another thread uses the library.",
		group: "rendering",
		state: "proven",
		checks: ["rawRGBAImageIsPlacedAndDrawn", "pngImageUsesTheInstalledDecoder"],
		negative_controls: [],
		gap: "",
		proving_run: "",
	},
	{
		sentence:
			"**Input.** Sync the key and mouse encoders from the terminal before each encode, and set the option-as-alt option again after every sync.",
		group: "input",
		state: "proven",
		checks: [
			"encoderFollowsTerminalModes",
			"optionAsAltSendsEscapePrefix",
			"optionAsAltOffSendsText",
		],
		negative_controls: ["negativeControlSkippedReapplyLosesOptionAsAlt"],
		gap: "",
		proving_run: "",
	},
	{
		sentence:
			"Give the mouse encoder the real surface geometry and button state, and send focus reports only while the program has enabled them.",
		group: "input",
		state: "proven",
		checks: [
			"mouseSgrPress",
			"mouseUntrackedSendsNothing",
			"focusReportedOnlyInMode1004",
		],
		negative_controls: [],
		gap: "",
		proving_run: "",
	},
	{
		sentence:
			"Paste through `ghostty_terminal_paste()` with its reject, confirm and retry flow, and use the selection gesture API for click counts and drags.",
		group: "input",
		state: "partial",
		checks: [
			"bracketedPaste",
			"unsafePasteNeedsConfirmation",
			"doubleClickSelectsWord",
			"dragSelectsCells",
		],
		negative_controls: [],
		gap: "Reject and the retry with allowUnsafe are proven; the confirmation dialog is host UI, and the gesture is proven with synthetic events, not a person's clicks.",
		proving_run:
			"A window run where a person pastes text with a newline, sees the confirmation, confirms, and double-clicks a word.",
	},
	{
		sentence:
			"**Memory and search.** Set the scrollback limits explicitly, because the default keeps about one page.",
		group: "memory-search",
		state: "proven",
		checks: ["limitsAreSetExplicitly"],
		negative_controls: ["negativeControlDefaultLimitKeepsLittle"],
		gap: "",
		proving_run: "",
	},
	{
		sentence:
			"Budget against the resident bytes in the library’s memory report, and adopt idle scrollback compression only when a Phase 1 budget needs it.",
		group: "memory-search",
		state: "partial",
		checks: ["limitsAreSetExplicitly", "residentBytesPerWorkload"],
		negative_controls: [],
		gap: "Resident bytes from the library's memory report are recorded for three workloads in rebuild/vt-pane/report.json beside BUD-memory-after-workload; that budget measures the whole app's physical footprint in a window and has no reference value yet, so the two are not comparable, no budget is checked, and compression stays off.",
		proving_run:
			"The operator records BUD-memory-after-workload, and the host app measures the rebuilt pane with the budget's own method.",
	},
	{
		sentence:
			"Match the reference for Kitty file, temporary-file and shared-memory image loading, which the library leaves off.",
		group: "memory-search",
		state: "proven",
		checks: [
			"fileMediumFollowsConfiguration",
			"temporaryFileMediumFollowsConfiguration",
			"sharedMemoryMediumFollowsConfiguration",
		],
		negative_controls: [
			"fileMediumFollowsConfiguration",
			"temporaryFileMediumFollowsConfiguration",
			"sharedMemoryMediumFollowsConfiguration",
		],
		gap: "",
		proving_run: "",
	},
	{
		sentence:
			"Tick search off the terminal lock and take the lock only to feed it.",
		group: "memory-search",
		state: "proven",
		checks: ["findsMatchesInScrollback", "searchTicksOffTheQueueAndFeedsOnIt"],
		negative_controls: ["negativeControlSearchTickOnTheQueueIsCaught"],
		gap: "",
		proving_run: "",
	},
];

// ---- Pane capabilities the throwaway pane did not make work -----------------

export interface PanState {
	pan: string;
	state: "works" | "partial" | "missing" | "needs-window";
	checks: string[];
	note: string;
}

export const PAN_STATES: PanState[] = [
	{
		pan: "PAN-configuration",
		state: "missing",
		checks: [],
		note: "PaneConfiguration is set in code; reading the user's config file is the host's.",
	},
	{
		pan: "PAN-cursor",
		state: "works",
		checks: [
			"cursorComesFromTheRenderState",
			"blockCursorFillsTheCell",
			"barCursorIsAThinLeftEdge",
			"underlineCursorIsAThinBottomEdge",
			"unfocusedCursorIsAHollowBlock",
			"blinkingCursorFollowsTheBlinkPhase",
		],
		note: "Position, visibility, style and blink come from the render state; focus and the blink phase come from the host; an unfocused cursor is a hollow block.",
	},
	{
		pan: "PAN-dirty-tracking",
		state: "works",
		checks: ["rowCacheFollowsDirtyRows"],
		note: "Rows are cached by row id and dirty flag; a clean frame rebuilds no row.",
	},
	{
		pan: "PAN-draw-cells",
		state: "partial",
		checks: [
			"shellOutputIsDrawn",
			"colorsAndAttributesReachTheBitmap",
			"wideAndCombiningCellsComeFromTheLibrary",
			"singleUnderlineIsOneLineBelowTheText",
			"doubleUnderlineIsTwoLines",
			"curlyUnderlineMovesUpAndDown",
			"dottedAndDashedUnderlinesHaveGaps",
			"underlineColorComesFromTheStyle",
			"strikethroughCrossesTheMiddle",
			"overlineIsAtTheTop",
		],
		note: "Text, colors, inverse, wide and combining cells, selection, the five underline styles with their color, strikethrough and overline reach the bitmap; ligatures are not drawn, because the drawer shapes one cell at a time and shaping across cells needs the host's configured font and grid-snapped glyph positions.",
	},
	{
		pan: "PAN-effect-clipboard-read",
		state: "works",
		checks: [
			"clipboardReadReachesPty",
			"clipboardReadDenied",
			"clipboardAnswersFromTheStoredDecision",
		],
		note: "Answered from the pane's stored decision through DecidedClipboard or another injected clipboard; denied by default.",
	},
	{
		pan: "PAN-effect-clipboard-write",
		state: "works",
		checks: [
			"eventsArrive",
			"clipboardWriteDenied",
			"clipboardAnswersFromTheStoredDecision",
		],
		note: "Answered from the pane's stored decision through DecidedClipboard or another injected clipboard; denied by default.",
	},
	{
		pan: "PAN-effect-program-status",
		state: "works",
		checks: ["programStatusIsSilent"],
		note: "Recorded off, as the reference leaves it unimplemented.",
	},
	{
		pan: "PAN-effect-render-hold",
		state: "works",
		checks: [
			"holdKeepsThePreviousFrame",
			"negativeControlNoCallbackShowsHalfFrame",
			"holdTimesOut",
		],
		note: "The renderer keeps the previous frame while held and ends a hold after its timeout.",
	},
	{
		pan: "PAN-font",
		state: "partial",
		checks: ["shellOutputIsDrawn"],
		note: "One system monospaced font measured with Core Text and Core Text's default fallback cascade; no configured fallback order, shaping across cells or ligatures.",
	},
	{
		pan: "PAN-images",
		state: "works",
		checks: [
			"rawRGBAImageIsPlacedAndDrawn",
			"pngImageUsesTheInstalledDecoder",
			"fileMediumFollowsConfiguration",
			"temporaryFileMediumFollowsConfiguration",
			"sharedMemoryMediumFollowsConfiguration",
			"unchangedImageIsNotCopiedAgain",
		],
		note: "Kitty placements from the render state are drawn; the file, temporary-file and shared-memory media follow the host's temporary folder as the reference's do; pixels and textures are made once per generation.",
	},
	{
		pan: "PAN-key-events",
		state: "needs-window",
		checks: [
			"keyDownReachesThePty",
			"optionAsAltSendsEscapePrefix",
			"markedTextStaysInTheViewUntilCommitted",
			"unmarkTextDropsTheMarkedText",
			"candidateWindowSitsAtTheCursor",
		],
		note: "PaneView maps key events through KeyMap and handles marked text, commit and the candidate rect through NSTextInputClient, proven by direct calls on a view in no window; the input context's path inside keyDown needs a window and a person typing with an input method.",
	},
	{
		pan: "PAN-keybindings",
		state: "missing",
		checks: [],
		note: "Keybindings are the host's; the package forwards every key.",
	},
	{
		pan: "PAN-pty-io",
		state: "works",
		checks: [
			"typedLineRuns",
			"readerStopsWhileTheTerminalIsBusy",
			"primaryDeviceAttributesWithClipboard",
		],
		note: "Output is fed in 64 KiB reads with backpressure; replies and input are queued to the PTY.",
	},
	{
		pan: "PAN-resize",
		state: "works",
		checks: ["resizeReachesTheChild", "frameSizeResizesTheGrid"],
		note: "The terminal and the PTY window size change together.",
	},
	{
		pan: "PAN-selection-gesture",
		state: "works",
		checks: ["doubleClickSelectsWord", "dragSelectsCells"],
		note: "Clicks and drags go through the selection gesture API.",
	},
	{
		pan: "PAN-threading",
		state: "works",
		checks: [
			"offQueueCallIsRefused",
			"concurrentUseFromManyThreads",
			"renderStateCallsRunOnTheirExecutors",
			"searchTicksOffTheQueueAndFeedsOnIt",
		],
		note: "Every terminal call runs on one serial queue; a probe records begin_update and search feeds on it, and end_update, clean and search ticks off it.",
	},
	{
		pan: "PAN-window",
		state: "needs-window",
		checks: ["refreshDrawsIntoTheLayer"],
		note: "PaneView draws into its layer offscreen; no window was shown on this Mac.",
	},
];

// ---- Adapter operations ------------------------------------------------------

export interface AdapterCoverage {
	adp: string;
	/**
	 * `provided` only when the package gives the host every part of the
	 * operation the direct design needs; `partial` when a part is missing or
	 * untested, and the note says which. A part the direct design does not
	 * need is named in the note of a provided operation.
	 */
	coverage: "provided" | "partial";
	symbols: string[];
	/**
	 * The `yen-vt` tests that exercise the operation: each calls or reads one
	 * of its symbols and asserts on the result. Empty when no test does.
	 */
	checks: string[];
	note: string;
}

/** ADP operations the package provides; every other operation is not provided. */
export const ADAPTER_COVERAGE: AdapterCoverage[] = [
	{
		adp: "ADP-callbacks.clipboard-read",
		coverage: "partial",
		symbols: ["PaneClipboard", "DecidedClipboard"],
		checks: [
			"clipboardAnswersFromTheStoredDecision",
			"clipboardDeniesWhatTheDecisionDenies",
			"clipboardHostWorkRunsOnTheMainQueue",
			"clipboardAnswersWhileTheHostIsBusy",
		],
		note: "DecidedClipboard answers from the stored decision; asking the user and the system pasteboard are the host's.",
	},
	{
		adp: "ADP-callbacks.clipboard-write",
		coverage: "partial",
		symbols: ["PaneClipboard", "DecidedClipboard"],
		checks: [
			"clipboardAnswersFromTheStoredDecision",
			"clipboardDeniesWhatTheDecisionDenies",
		],
		note: "DecidedClipboard answers from the stored decision; asking the user and the system pasteboard are the host's.",
	},
	{
		adp: "ADP-config.color-scheme",
		coverage: "provided",
		symbols: ["colorScheme"],
		checks: [],
		note: "",
	},
	{
		adp: "ADP-events.process",
		coverage: "partial",
		symbols: ["ProcessExit", "waitForExit"],
		checks: [
			"exitStatusIsReported",
			"signalReachesOnlyTheRecordedChild",
			"outputEndsAfterExit",
		],
		note: "No terminal IO export.",
	},
	{
		adp: "ADP-events.render",
		coverage: "partial",
		symbols: ["cellSize", "renderHoldTimeouts"],
		checks: ["holdTimesOut"],
		note: "No color-change or renderer-health events.",
	},
	{
		adp: "ADP-events.search",
		coverage: "partial",
		symbols: ["SearchResult", "search"],
		checks: ["findsMatchesInScrollback", "searchTicksOffTheQueueAndFeedsOnIt"],
		note: "The match count and the selected match's text; no index of the selected match.",
	},
	{
		adp: "ADP-events.terminal",
		coverage: "provided",
		symbols: ["PaneEvent", "EventSink"],
		checks: [],
		note: "",
	},
	{
		adp: "ADP-events.window",
		coverage: "partial",
		symbols: ["PaneEvent"],
		checks: [],
		note: "Only the resize-window request.",
	},
	{
		adp: "ADP-input.binding-terminal",
		coverage: "partial",
		symbols: ["scrollToTop", "scrollToBottom", "search"],
		checks: ["viewportScrollsThroughHistory", "findsMatchesInScrollback"],
		note: "No select-all or reset action.",
	},
	{
		adp: "ADP-input.focus",
		coverage: "provided",
		symbols: ["focus"],
		checks: ["focusReportedOnlyInMode1004", "unfocusedCursorIsAHollowBlock"],
		note: "",
	},
	{
		adp: "ADP-input.key",
		coverage: "provided",
		symbols: ["KeyInput", "optionAsAlt", "KeyMap"],
		checks: [
			"optionAsAltSendsEscapePrefix",
			"optionAsAltOffSendsText",
			"encoderFollowsTerminalModes",
			"interruptFromTheKeyboardReachesTheForegroundJob",
		],
		note: "No layout-change call: each key event carries the text AppKit produced for it.",
	},
	{
		adp: "ADP-input.mouse",
		coverage: "partial",
		symbols: ["MouseInput", "selectionGesture"],
		checks: [
			"mouseSgrPress",
			"mouseUntrackedSendsNothing",
			"doubleClickSelectsWord",
			"dragSelectsCells",
		],
		note: "Buttons, motion and selection gestures; no scroll or pressure event.",
	},
	{
		adp: "ADP-input.selection-read",
		coverage: "partial",
		symbols: ["selectionText", "screenText", "selectionGesture"],
		checks: [
			"doubleClickSelectsWord",
			"dragSelectsCells",
			"outputEndsAfterExit",
		],
		note: "The selection and the whole screen; no read of another range, and no test of a deep press.",
	},
	{
		adp: "ADP-input.text",
		coverage: "partial",
		symbols: ["paste"],
		checks: ["bracketedPaste", "unsafePasteNeedsConfirmation"],
		note: "Paste only; typed text goes through key events.",
	},
	{
		adp: "ADP-lifecycle.init",
		coverage: "partial",
		symbols: ["VTLibrary"],
		checks: ["linkedLibraryIsThePinnedRelease"],
		note: "Library bootstrap and version; no process-argument handling.",
	},
	{
		adp: "ADP-lifecycle.quit",
		coverage: "partial",
		symbols: ["close"],
		checks: ["teardownReapsTheChild", "teardownKillsAChildThatIgnoresHangup"],
		note: "Closes a pane; no confirmation query.",
	},
	{
		adp: "ADP-process.query",
		coverage: "partial",
		symbols: ["childPID", "foregroundProcessGroup", "exitStatus"],
		checks: [
			"signalReachesOnlyTheRecordedChild",
			"exitStatusIsReported",
			"teardownReapsTheChild",
		],
		note: "No tty name.",
	},
	{
		adp: "ADP-render.geometry",
		coverage: "partial",
		symbols: ["resize", "geometry"],
		checks: ["resizeReachesTheChild", "frameSizeResizesTheGrid"],
		note: "The grid and cell size; no test draws at a backing scale other than 1, and no display identifier is taken.",
	},
	{
		adp: "ADP-surface.create",
		coverage: "partial",
		symbols: ["Pane", "PaneConfiguration"],
		checks: [
			"sharedDrawerDrawsEachPanesOwnImage",
			"negativeControlDefaultLimitKeepsLittle",
		],
		note: "A pane from a configuration; no inheritance of font size and working directory from a parent pane.",
	},
	{
		adp: "ADP-surface.free",
		coverage: "provided",
		symbols: ["close"],
		checks: [
			"teardownReapsTheChild",
			"teardownKillsAChildThatIgnoresHangup",
			"callbackContextLivesAsLongAsTheTerminal",
		],
		note: "",
	},
];

// ---- Rules -------------------------------------------------------------------

export interface Finding {
	where: string;
	problem: string;
}

/** Evidence lines under a plan item cite the repository; requirements do not. */
function isEvidence(line: string): boolean {
	return /`rebuild\/|`yen-vt|16-rebuild\.md#/.test(line);
}

/** The guide links that end the wiring item are not a sentence. */
function stripLinks(line: string): string {
	return line.replace(/(\s*·?\s*\[[^\]]+\]\(https:[^)]+\))+\s*$/, "").trim();
}

/** The requirement sentences under one item of the direct backend entry. */
export function requirementSentences(todos: string, item: string): string[] {
	const lines = directBackendEntry(todos).split("\n");
	const start = lines.indexOf(`- ${item}`);
	if (start < 0) return [];
	const out = [item];
	for (const line of lines.slice(start + 1)) {
		if (!line.startsWith("  ")) break;
		const text = stripLinks(line.trim());
		if (text && !isEvidence(text)) out.push(text);
	}
	return out;
}

/** Requirement-sentence coverage: each sentence exactly one row, no extra rows. */
export function coverageFindings(
	sentences: string[],
	requirements: Requirement[],
): Finding[] {
	const findings: Finding[] = [];
	for (const s of sentences) {
		const n = requirements.filter((r) => r.sentence === s).length;
		if (n !== 1)
			findings.push({
				where: s.slice(0, 60),
				problem: `${n} rows for this sentence`,
			});
	}
	for (const r of requirements.filter((r) => !sentences.includes(r.sentence)))
		findings.push({
			where: r.sentence.slice(0, 60),
			problem: "row for a sentence the plan items do not hold",
		});
	return findings;
}

/** One requirement's own rules: a proven row has checks and no gap. */
export function requirementFindings(
	r: Requirement,
	known: Set<string>,
): Finding[] {
	const where = r.sentence.slice(0, 60);
	const problems: string[] = [];
	if (r.state === "proven" && r.checks.length === 0)
		problems.push("proven without a check");
	if (r.state === "proven" && (r.gap || r.proving_run))
		problems.push("proven with a gap");
	if (r.state !== "proven" && (!r.gap || !r.proving_run))
		problems.push(`${r.state} without a gap and a proving run`);
	for (const c of [...r.checks, ...r.negative_controls].filter(
		(c) => !known.has(c),
	))
		problems.push(`unknown check ${c}`);
	return problems.map((problem) => ({ where, problem }));
}

/**
 * Checks a working pane capability cites that the committed run did not
 * pass: a PAN row cannot say `works` on a test that was not run.
 */
export function panUnexecutedFindings(
	pans: PanState[],
	passed: string[] | null,
): Finding[] {
	if (passed === null) return [{ where: "report", problem: "no run report" }];
	return pans
		.filter((p) => p.state === "works")
		.flatMap((p) =>
			p.checks
				.filter((c) => !c.startsWith("ts:") && !passed.includes(c))
				.map((c) => ({
					where: p.pan,
					problem: `check ${c} did not pass in the report`,
				})),
		);
}

/**
 * Negative controls a proven row cites that the committed run did not show:
 * a Swift control must have passed, and a gated one (run alone by
 * 93-vt-pane-run.ts) must be recorded as observed.
 */
export function controlFindings(
	requirements: Requirement[],
	passed: string[] | null,
	observed: { test?: string; observed: boolean }[],
	gated: string[],
): Finding[] {
	if (passed === null) return [{ where: "report", problem: "no run report" }];
	const findings: Finding[] = [];
	for (const r of requirements.filter((r) => r.state === "proven")) {
		for (const c of r.negative_controls.filter((c) => !c.startsWith("ts:"))) {
			const shown = gated.includes(c)
				? observed.some((o) => o.test === c && o.observed)
				: passed.includes(c);
			if (!shown)
				findings.push({
					where: r.sentence.slice(0, 60),
					problem: `negative control ${c} is not in the report`,
				});
		}
	}
	return findings;
}

/** Swift checks a proven row cites that the committed run did not pass. */
export function unexecutedFindings(
	requirements: Requirement[],
	passed: string[] | null,
): Finding[] {
	if (passed === null) return [{ where: "report", problem: "no run report" }];
	const findings: Finding[] = [];
	for (const r of requirements.filter((r) => r.state === "proven")) {
		for (const c of r.checks.filter(
			(c) => !c.startsWith("ts:") && !passed.includes(c),
		))
			findings.push({
				where: r.sentence.slice(0, 60),
				problem: `check ${c} did not pass in the report`,
			});
	}
	return findings;
}

/** The identity answers in Identity.swift against the EID rows' expected text. */
export function identityFindings(
	source: string,
	eid: Record<string, string>,
): Finding[] {
	const want: [string, RegExp, string][] = [
		[
			"EID-da1",
			/da1Conformance: (\d+), da1Features: \[(\d+)\], da1ClipboardFeature: (\d+)/,
			"\\x1b[?$1;$2;$3c",
		],
		["EID-da2", /da2: \((\d+), (\d+), (\d+)\)/, "\\x1b[>$1;$2;$3c"],
		["EID-term", /static let term = "([^"]+)"/, "TERM=$1"],
		[
			"EID-term-program",
			/static let termProgram = "([^"]+)"/,
			"TERM_PROGRAM=$1",
		],
		["EID-colorterm", /static let colorTerm = "([^"]+)"/, "COLORTERM=$1"],
		["EID-xtversion", /xtversion: "(yen) \\\(version\)"/, "|$1 1.0."],
	];
	const findings: Finding[] = [];
	for (const [id, re, template] of want) {
		const m = re.exec(source);
		const expected = eid[id];
		if (!m || expected === undefined) {
			findings.push({
				where: id,
				problem: m ? "no EID row" : "not found in Identity.swift",
			});
			continue;
		}
		const answer = m[0].replace(re, template);
		if (!expected.includes(answer))
			findings.push({
				where: id,
				problem: `${answer} is not in "${expected}"`,
			});
	}
	return findings;
}
