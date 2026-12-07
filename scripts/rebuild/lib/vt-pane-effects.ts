// The authored effect decisions of the direct VT pane (`_docs/16-rebuild.md`
// → Direct VT pane → Effects): for every effect option of the pinned headers,
// the callback or the recorded off decision, why, what the reference engine
// does for the same sequence at the engine pin, and the Swift tests that prove
// the answer reaches the pty. 94-vt-effect-decisions.ts turns this into the
// EFD rows and checks it against the headers' rows, the package source and
// the run report.

export const REFERENCE_FILE =
	"yen-terminal/ghostty/src/termio/stream_handler.zig";
export const EFFECTS_SOURCE = "yen-vt/Sources/YenVT/Effects.swift";

export interface EffectDecision {
	option: string;
	decision: "callback" | "off";
	sequence: string;
	reason: string;
	reference_line: number;
	/** Text that must appear on the cited reference line. */
	reference_quote: string;
	reference_behavior: string;
	/** Swift Testing functions in yen-vt that prove the decision. */
	checks: string[];
	/** Empty when the pane answers exactly as the reference does. */
	difference: string;
}

export const EFFECT_DECISIONS: EffectDecision[] = [
	{
		option: "GHOSTTY_TERMINAL_OPT_WRITE_PTY",
		decision: "callback",
		sequence: "every reply the terminal writes",
		reason:
			"Registered first; queues the bytes on the pty writer without blocking, so every other answer reaches the child.",
		reference_line: 153,
		reference_quote: "fn messageWriter",
		reference_behavior:
			"Replies go to the pty through the termio message writer.",
		checks: [
			"primaryDeviceAttributesWithClipboard",
			"sizeReport",
			"bracketedPaste",
		],
		difference: "",
	},
	{
		option: "GHOSTTY_TERMINAL_OPT_BELL",
		decision: "callback",
		sequence: "BEL",
		reason:
			"Hands a bell event to the host on the sink queue; the app decides sound, badge or flash.",
		reference_line: 238,
		reference_quote: ".bell => self.bell()",
		reference_behavior: "Tells the surface to ring the bell.",
		checks: ["eventsArrive"],
		difference: "",
	},
	{
		option: "GHOSTTY_TERMINAL_OPT_ENQUIRY",
		decision: "callback",
		sequence: "ENQ",
		reason:
			"Answers with the configured enquiry response, empty by default as in the reference.",
		reference_line: 250,
		reference_quote: ".enquiry => try self.enquiry()",
		reference_behavior:
			"Writes the enquiry-response setting, empty by default.",
		checks: ["enquiryAnswersEmpty"],
		difference: "",
	},
	{
		option: "GHOSTTY_TERMINAL_OPT_XTVERSION",
		decision: "callback",
		sequence: "CSI > q",
		reason:
			"Answers `yen <version>` (EID-xtversion); the library default would say libghostty.",
		reference_line: 331,
		reference_quote: ".xtversion => try self.reportXtversion()",
		reference_behavior: "Writes DCS > | yen <version> ST.",
		checks: ["xtversion", "negativeControlLibraryDefaultsDiffer"],
		difference: "",
	},
	{
		option: "GHOSTTY_TERMINAL_OPT_TITLE_CHANGED",
		decision: "callback",
		sequence: "OSC 0 and OSC 2",
		reason: "Copies the title from the terminal and hands it to the host.",
		reference_line: 360,
		reference_quote: ".window_title => try self.windowTitle(value.title)",
		reference_behavior: "Sets the surface title.",
		checks: ["eventsArrive"],
		difference: "",
	},
	{
		option: "GHOSTTY_TERMINAL_OPT_SIZE",
		decision: "callback",
		sequence: "CSI 14 t, CSI 16 t, CSI 18 t",
		reason: "Answers from the pane geometry the terminal queue owns.",
		reference_line: 329,
		reference_quote: ".size_report => self.sendSizeReport(value)",
		reference_behavior: "Writes the text-area size in cells or pixels.",
		checks: ["sizeReport"],
		difference: "",
	},
	{
		option: "GHOSTTY_TERMINAL_OPT_COLOR_SCHEME",
		decision: "callback",
		sequence: "CSI ? 996 n",
		reason: "Answers from the host's light or dark setting.",
		reference_line: 906,
		reference_quote:
			".color_scheme => self.messageWriter(.{ .color_scheme_report",
		reference_behavior: "Writes CSI ? 997 ; 1 n for dark or ; 2 n for light.",
		checks: ["colorSchemeReport"],
		difference: "",
	},
	{
		option: "GHOSTTY_TERMINAL_OPT_DEVICE_ATTRIBUTES",
		decision: "callback",
		sequence: "CSI c, CSI > c, CSI = c",
		reason:
			"Answers DA1 and DA2 as the identity rows say, with 52 only while clipboard writes are allowed.",
		reference_line: 332,
		reference_quote: ".device_attributes => try self.deviceAttributes(value)",
		reference_behavior:
			"DA1 CSI ? 62 ; 22 ; 52 c (52 only when clipboard-write is not deny), DA2 CSI > 1 ; 10 ; 0 c, DA3 unanswered.",
		checks: [
			"primaryDeviceAttributesWithClipboard",
			"primaryDeviceAttributesWithoutClipboard",
			"secondaryDeviceAttributes",
			"tertiaryDeviceAttributesDifferFromReference",
		],
		difference:
			"The library always answers DA3 with DCS ! | 00000000 ST; the reference does not answer DA3.",
	},
	{
		option: "GHOSTTY_TERMINAL_OPT_PWD_CHANGED",
		decision: "callback",
		sequence: "OSC 7",
		reason: "Copies the working-folder URL and hands it to the host.",
		reference_line: 361,
		reference_quote: ".report_pwd => try self.reportPwd(value.url)",
		reference_behavior: "Records the working folder for new tabs and splits.",
		checks: ["eventsArrive"],
		difference: "",
	},
	{
		option: "GHOSTTY_TERMINAL_OPT_CLIPBOARD_WRITE",
		decision: "callback",
		sequence: "OSC 52 write, OSC 1337, OSC 5522 write",
		reason:
			"Answers through the injected clipboard before returning; the package's default clipboard denies.",
		reference_line: 365,
		reference_quote:
			".clipboard_contents => try self.clipboardContents(value.kind, value.data)",
		reference_behavior:
			"Writes the clipboard subject to clipboard-write (allow, ask or deny).",
		checks: ["eventsArrive", "clipboardWriteDenied"],
		difference: "",
	},
	{
		option: "GHOSTTY_TERMINAL_OPT_DESKTOP_NOTIFICATION",
		decision: "callback",
		sequence: "OSC 9 and OSC 777",
		reason:
			"Copies title and body and hands them to the host, which posts the notification.",
		reference_line: 362,
		reference_quote:
			".show_desktop_notification => try self.showDesktopNotification",
		reference_behavior: "Shows a desktop notification.",
		checks: ["eventsArrive"],
		difference: "",
	},
	{
		option: "GHOSTTY_TERMINAL_OPT_PROGRESS_REPORT",
		decision: "callback",
		sequence: "OSC 9 ; 4",
		reason: "Hands state and percent to the host's progress bar.",
		reference_line: 363,
		reference_quote: ".progress_report => self.progressReport(value)",
		reference_behavior: "Shows the progress in the surface.",
		checks: ["eventsArrive"],
		difference: "",
	},
	{
		option: "GHOSTTY_TERMINAL_OPT_UNKNOWN_SEQUENCE",
		decision: "callback",
		sequence: "unrecognized OSC and APC",
		reason:
			"Observed only, capped at 2048 bytes, so diagnostics can count sequences the library ignores; it never answers.",
		reference_line: 392,
		reference_quote: ".osc_unknown",
		reference_behavior: "Ignores the sequence.",
		checks: ["eventsArrive"],
		difference: "",
	},
	{
		option: "GHOSTTY_TERMINAL_OPT_CLIPBOARD_READ",
		decision: "callback",
		sequence: "OSC 52 ; ? and OSC 5522 read",
		reason:
			"Answers through the injected clipboard before returning; the package's default clipboard denies.",
		reference_line: 365,
		reference_quote:
			".clipboard_contents => try self.clipboardContents(value.kind, value.data)",
		reference_behavior:
			"Reads the clipboard subject to clipboard-read; on deny it writes nothing.",
		checks: ["clipboardReadReachesPty", "clipboardReadDenied"],
		difference:
			"On deny the library answers OSC 52 with an empty payload; the reference writes nothing. No clipboard data reaches the child either way.",
	},
	{
		option: "GHOSTTY_TERMINAL_OPT_RENDER_HOLD",
		decision: "callback",
		sequence: "DEC mode 2026 set and reset",
		reason:
			"The renderer captures the frame when the hold begins, skips updates while held, and ends a hold that outlives its timeout.",
		reference_line: 754,
		reference_quote: ".synchronized_output => {",
		reference_behavior:
			"Starts synchronized output in the renderer, which holds frames until reset or its timer fires.",
		checks: [
			"holdKeepsThePreviousFrame",
			"negativeControlNoCallbackShowsHalfFrame",
			"holdTimesOut",
		],
		difference: "",
	},
	{
		option: "GHOSTTY_TERMINAL_OPT_SEMANTIC_PROMPT",
		decision: "callback",
		sequence: "OSC 133",
		reason:
			"Hands the prompt mark to the host for prompt navigation and output selection.",
		reference_line: 366,
		reference_quote: ".semantic_prompt => try self.semanticPrompt(value)",
		reference_behavior: "Marks prompt, input and output rows.",
		checks: ["eventsArrive"],
		difference: "",
	},
	{
		option: "GHOSTTY_TERMINAL_OPT_RESET",
		decision: "callback",
		sequence: "RIS (ESC c)",
		reason:
			"Tells the host, which drops per-pane state such as clipboard grants.",
		reference_line: 295,
		reference_quote: ".full_reset => try self.fullReset()",
		reference_behavior: "Resets the terminal and clears clipboard grants.",
		checks: ["eventsArrive"],
		difference: "",
	},
	{
		option: "GHOSTTY_TERMINAL_OPT_PROGRAM_STATUS",
		decision: "off",
		sequence: "OSC 7501",
		reason:
			"The reference leaves OSC 7501 unimplemented, and a registered callback would answer OSC 7501 ; ? queries.",
		reference_line: 393,
		reference_quote: ".program_status",
		reference_behavior: "Ignores the sequence.",
		checks: ["programStatusIsSilent"],
		difference: "",
	},
	{
		option: "GHOSTTY_TERMINAL_OPT_RESIZE_WINDOW",
		decision: "callback",
		sequence: "CSI 8 ; rows ; cols t",
		reason: "A pane does not own its window, so the request goes to the host.",
		reference_line: 330,
		reference_quote:
			".resize_window => self.surfaceMessageWriter(.{ .resize_window = value })",
		reference_behavior: "Asks the surface to resize its window.",
		checks: ["eventsArrive"],
		difference: "",
	},
];

// ---- Rows and checks (94-vt-effect-decisions.ts, tests/217) -----------------

export const EFD_ROWS = "rebuild/rows/vt-effect-decisions.jsonl";

export interface EffectInputs {
	/** Option names whose value type is a callback (…Fn), from the ESR rows. */
	effectOptions: string[];
	effectsSource: string;
	declaredTests: string[];
	/** Tests that passed in the committed run report, or null with no report. */
	passedTests: string[] | null;
}

export interface Finding {
	where: string;
	problem: string;
}

function kebab(option: string): string {
	return option
		.replace(/^GHOSTTY_TERMINAL_OPT_/, "")
		.toLowerCase()
		.replace(/_/g, "-");
}

/** How Effects.swift registers an option: "callback", "off", or a problem. */
export function sourceDecision(source: string, option: string): string {
	const code = source.replace(/\/\/[^\n]*/g, "");
	const on =
		code.match(new RegExp(`\\bon\\(t,\\s*${option}\\b`, "g"))?.length ?? 0;
	const off =
		code.match(new RegExp(`\\boff\\(t,\\s*${option}\\b`, "g"))?.length ?? 0;
	if (on + off === 0) return "missing";
	if (on + off > 1) return "registered more than once";
	return on === 1 ? "callback" : "off";
}

/** The first option Effects.swift registers with a callback. */
export function firstRegistered(source: string): string | null {
	const code = source.replace(/\/\/[^\n]*/g, "");
	return /\bon\(t,\s*(GHOSTTY_TERMINAL_OPT_\w+)/.exec(code)?.[1] ?? null;
}

function decisionFindings(inputs: EffectInputs, d: EffectDecision): Finding[] {
	const problems: string[] = [];
	if (!inputs.effectOptions.includes(d.option))
		problems.push("decision for an option the headers do not have");
	const actual = sourceDecision(inputs.effectsSource, d.option);
	if (actual !== d.decision)
		problems.push(`decision ${d.decision}, source says ${actual}`);
	if (d.checks.length === 0) problems.push("no check");
	for (const check of d.checks.filter((c) => !inputs.declaredTests.includes(c)))
		problems.push(`check ${check} is not a declared test`);
	return problems.map((problem) => ({ where: d.option, problem }));
}

export function effectFindings(
	inputs: EffectInputs,
	decisions = EFFECT_DECISIONS,
): Finding[] {
	const decided = new Set(decisions.map((d) => d.option));
	const findings: Finding[] = inputs.effectOptions
		.filter((option) => !decided.has(option))
		.map((option) => ({ where: option, problem: "effect has no decision" }));
	for (const d of decisions) findings.push(...decisionFindings(inputs, d));
	if (
		firstRegistered(inputs.effectsSource) !== "GHOSTTY_TERMINAL_OPT_WRITE_PTY"
	)
		findings.push({
			where: EFFECTS_SOURCE,
			problem: "the pty write callback is not registered first",
		});
	return findings;
}

export function effectRows(
	inputs: EffectInputs,
	decisions = EFFECT_DECISIONS,
): Record<string, unknown>[] {
	return decisions.map((d) => {
		const executed =
			inputs.passedTests !== null &&
			d.checks.every((c) => inputs.passedTests?.includes(c));
		return {
			checks: d.checks,
			decision: d.decision,
			difference: d.difference || null,
			differs_from_reference: d.difference !== "",
			evidence: executed ? "executed" : "source-inspected",
			id: `EFD-${kebab(d.option)}`,
			option: d.option,
			owner: "_docs/16-rebuild.md",
			reason: d.reason,
			reference: `${REFERENCE_FILE}:${d.reference_line}`,
			reference_behavior: d.reference_behavior,
			reference_quote: d.reference_quote,
			sequence: d.sequence,
		};
	});
}

/** With the reference mirror present: each cited line holds its quote. */
export function referenceFindings(
	referenceText: string,
	decisions = EFFECT_DECISIONS,
): Finding[] {
	const lines = referenceText.split("\n");
	return decisions
		.filter(
			(d) => !(lines[d.reference_line - 1] ?? "").includes(d.reference_quote),
		)
		.map((d) => ({
			where: d.option,
			problem: `${REFERENCE_FILE}:${d.reference_line} does not hold the quote`,
		}));
}
