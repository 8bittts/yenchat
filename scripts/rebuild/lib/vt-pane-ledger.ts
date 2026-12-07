// The wiring ledger of the direct VT pane (`_docs/16-rebuild.md` → Direct VT
// pane → Wiring ledger): one authored entry per requirement sentence of the
// second and third Phase 4 checkboxes in `_docs/todos.md`, the real pane's
// state for each pane capability the throwaway pane did not make work, and
// which adapter operations the package provides. 95-vt-pane-ledger.ts turns
// this into the VTP rows and the adapter coverage record; tests/217 checks
// the rules offline.

export const TODOS_FILE = "_docs/todos.md";
export const VTP_ROWS = "rebuild/rows/vt-pane-wiring.jsonl";
export const IDENTITY_SOURCE = "yen-vt/Sources/YenVT/Identity.swift";

/** The two checkboxes whose sentences are requirements of this slice. */
export const CHECKBOXES = [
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
		sentence: CHECKBOXES[0] as string,
		group: "pane",
		state: "partial",
		checks: [
			"linkedLibraryIsThePinnedRelease",
			"typedLineRuns",
			"shellOutputIsDrawn",
			"keyDownReachesThePty",
		],
		negative_controls: ["negativeControlChangedCellIsCaught"],
		gap: "The pane runs a real shell on a real PTY and draws offscreen; no window was shown and no person typed into it.",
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
		sentence: CHECKBOXES[1] as string,
		group: "pane",
		state: "partial",
		checks: ["ts:effectFindings", "ts:uncheckedResultFindings"],
		negative_controls: ["ts:effectFindings", "ts:uncheckedResultFindings"],
		gap: "Each guide rule below is its own row; this row is partial while any of them is.",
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
		state: "partial",
		checks: [
			"eventsArrive",
			"clipboardReadReachesPty",
			"offQueueCallIsRefused",
		],
		negative_controls: [],
		gap: "The clipboard callbacks wait for the injected clipboard, because the library needs the answer before the callback returns; a host clipboard that asks the user would block the terminal queue. Copying and the hop to the sink queue are proven; the main-actor hop is the host's.",
		proving_run:
			"A host clipboard that answers from a stored per-pane decision, and a test that fails when a clipboard callback waits on the main actor.",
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
		state: "partial",
		checks: ["concurrentUseFromManyThreads"],
		negative_controls: [],
		gap: "RenderPipeline.capture calls begin_update inside the terminal queue and end_update after it returns; this is source-inspected, and no check fails if end_update moves onto the queue.",
		proving_run:
			"A test that records the executor of each render-state call and fails when end_update runs on the terminal queue.",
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
		state: "partial",
		checks: ["rowCacheFollowsDirtyRows"],
		negative_controls: [],
		gap: "The row cache is keyed on row id and dirty flag and is proven; the drawer shapes each cell with Core Text and keeps no shaped-text cache, and the image copy per generation has no check.",
		proving_run:
			"A renderer slice with a shaped-run cache, and a test that redraws an unchanged image and fails when its pixels are copied again.",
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
		checks: ["limitsAreSetExplicitly"],
		negative_controls: [],
		gap: "Pane.memory reads the library's report and a test reads resident bytes; no budget was compared, and compression stays off.",
		proving_run:
			"The comparison slice measures resident bytes per workload against the BUD memory rows.",
	},
	{
		sentence:
			"Match the reference for Kitty file, temporary-file and shared-memory image loading, which the library leaves off.",
		group: "memory-search",
		state: "partial",
		checks: ["fileMediumFollowsConfiguration"],
		negative_controls: ["fileMediumFollowsConfiguration"],
		gap: "The file medium is proven on and off; the temporary-file and shared-memory media are set but have no check.",
		proving_run:
			"Tests that load an image through t=t and t=s with each medium on and off.",
	},
	{
		sentence:
			"Tick search off the terminal lock and take the lock only to feed it.",
		group: "memory-search",
		state: "partial",
		checks: ["findsMatchesInScrollback"],
		negative_controls: [],
		gap: "Search finds matches with ticks and feeds counted; that ticks run off the terminal queue is source-inspected only.",
		proving_run:
			"A test that fails when PaneSearch ticks on the terminal queue.",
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
		state: "partial",
		checks: ["cursorComesFromTheRenderState"],
		note: "Position and visibility come from the render state and are drawn as an outline; style and blink are not drawn.",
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
		],
		note: "Text, colors, inverse, wide and combining cells and selection reach the bitmap; underline, strikethrough and ligatures are not drawn.",
	},
	{
		pan: "PAN-effect-clipboard-read",
		state: "works",
		checks: ["clipboardReadReachesPty", "clipboardReadDenied"],
		note: "Answered through the injected clipboard; denied by default.",
	},
	{
		pan: "PAN-effect-clipboard-write",
		state: "works",
		checks: ["eventsArrive", "clipboardWriteDenied"],
		note: "Answered through the injected clipboard; denied by default.",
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
		state: "partial",
		checks: [
			"rawRGBAImageIsPlacedAndDrawn",
			"pngImageUsesTheInstalledDecoder",
			"fileMediumFollowsConfiguration",
		],
		note: "Kitty placements from the render state are drawn; the temporary-file and shared-memory media have no check.",
	},
	{
		pan: "PAN-key-events",
		state: "partial",
		checks: ["keyDownReachesThePty", "optionAsAltSendsEscapePrefix"],
		note: "PaneView maps NSEvent key events through KeyMap; the input method and marked text are not handled.",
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
		state: "partial",
		checks: ["offQueueCallIsRefused", "concurrentUseFromManyThreads"],
		note: "Every terminal call runs on one serial queue and capture runs off it; end_update off the lock is source-inspected only.",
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
	coverage: "provided" | "partial";
	symbols: string[];
	note: string;
}

/** ADP operations the package provides; every other operation is not provided. */
export const ADAPTER_COVERAGE: AdapterCoverage[] = [
	{
		adp: "ADP-callbacks.clipboard-read",
		coverage: "partial",
		symbols: ["PaneClipboard"],
		note: "The confirmation is the host's.",
	},
	{
		adp: "ADP-callbacks.clipboard-write",
		coverage: "partial",
		symbols: ["PaneClipboard"],
		note: "The confirmation is the host's.",
	},
	{
		adp: "ADP-config.color-scheme",
		coverage: "provided",
		symbols: ["colorScheme"],
		note: "",
	},
	{
		adp: "ADP-events.process",
		coverage: "partial",
		symbols: ["ProcessExit", "waitForExit"],
		note: "No terminal IO export.",
	},
	{
		adp: "ADP-events.render",
		coverage: "partial",
		symbols: ["cellSize", "renderHoldTimeouts"],
		note: "No color-change or renderer-health events.",
	},
	{
		adp: "ADP-events.search",
		coverage: "provided",
		symbols: ["SearchResult"],
		note: "",
	},
	{
		adp: "ADP-events.terminal",
		coverage: "provided",
		symbols: ["PaneEvent", "EventSink"],
		note: "",
	},
	{
		adp: "ADP-events.window",
		coverage: "partial",
		symbols: ["PaneEvent"],
		note: "Only the resize-window request.",
	},
	{
		adp: "ADP-input.binding-terminal",
		coverage: "partial",
		symbols: ["scrollToTop", "scrollToBottom", "search"],
		note: "No select-all or reset action.",
	},
	{
		adp: "ADP-input.focus",
		coverage: "provided",
		symbols: ["focus"],
		note: "",
	},
	{
		adp: "ADP-input.key",
		coverage: "provided",
		symbols: ["KeyInput", "optionAsAlt", "KeyMap"],
		note: "",
	},
	{
		adp: "ADP-input.mouse",
		coverage: "provided",
		symbols: ["MouseInput", "selectionGesture"],
		note: "",
	},
	{
		adp: "ADP-input.selection-read",
		coverage: "provided",
		symbols: ["selectionText", "screenText"],
		note: "",
	},
	{
		adp: "ADP-input.text",
		coverage: "partial",
		symbols: ["paste"],
		note: "Paste only; typed text goes through key events.",
	},
	{
		adp: "ADP-lifecycle.init",
		coverage: "partial",
		symbols: ["VTLibrary"],
		note: "Library bootstrap and version; no process-argument handling.",
	},
	{
		adp: "ADP-lifecycle.quit",
		coverage: "partial",
		symbols: ["close"],
		note: "Closes a pane; no confirmation query.",
	},
	{
		adp: "ADP-process.query",
		coverage: "partial",
		symbols: ["childPID", "foregroundProcessGroup", "exitStatus"],
		note: "No tty name.",
	},
	{
		adp: "ADP-render.geometry",
		coverage: "provided",
		symbols: ["resize", "geometry"],
		note: "",
	},
	{
		adp: "ADP-surface.create",
		coverage: "provided",
		symbols: ["Pane", "PaneConfiguration"],
		note: "",
	},
	{
		adp: "ADP-surface.free",
		coverage: "provided",
		symbols: ["close"],
		note: "",
	},
];

// ---- Rules -------------------------------------------------------------------

export interface Finding {
	where: string;
	problem: string;
}

/** Evidence lines under a checkbox cite the repository; requirements do not. */
function isEvidence(line: string): boolean {
	return /`rebuild\/|`yen-vt|16-rebuild\.md#/.test(line);
}

/** The guide links that end the third checkbox are not a sentence. */
function stripLinks(line: string): string {
	return line.replace(/(\s*·?\s*\[[^\]]+\]\(https:[^)]+\))+\s*$/, "").trim();
}

/** The requirement sentences under one checkbox of `_docs/todos.md`. */
export function requirementSentences(
	todos: string,
	checkbox: string,
): string[] {
	const lines = todos.split("\n");
	const start = lines.findIndex(
		(l) => l === `- [ ] ${checkbox}` || l === `- [x] ${checkbox}`,
	);
	if (start < 0) return [];
	const out = [checkbox];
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
			problem: "row for a sentence the checkboxes do not hold",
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
