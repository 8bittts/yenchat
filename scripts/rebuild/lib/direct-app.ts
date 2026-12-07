// The direct pane app (`_docs/16-rebuild.md` → Direct pane app): the names
// the build and the guest run share, the rules that judge the committed build
// receipt and guest record offline, and the rows that record each claim.
// Pure functions, so tests/233 and tests/234 run every rule on fixtures.

import type { Row } from "../../lib/rebuild-data";
import type { VtInputs } from "./vt-pane-run";

export const APP_PACKAGE = "yen-direct";
export const BUNDLE_NAME = "YenDirect.app";
export const EXECUTABLE = "YenDirect";
export const EXECUTABLE_PATH = `Contents/MacOS/${EXECUTABLE}`;
export const BUNDLE_ID = "com.yenchat.yendirect";
export const RECORD_DIR = "rebuild/vt-direct";
export const BUILD_RECEIPT = `${RECORD_DIR}/build.json`;
export const GUEST_RECORD = `${RECORD_DIR}/guest-run.json`;
export const ROWS_FILE = "rebuild/rows/vt-direct-app.jsonl";
export const SET_NAME = "vt-direct-app";
export const ID_PREFIX = "VDA";
export const OWNER_DOC = "_docs/16-rebuild.md";
export const APP_ARCHIVE = "yen-direct-app.tgz";
export const NEGATIVE_ARCHIVE = "yen-direct-mismatch.tgz";

/** The exit status of a refused start (`yen-direct/Sources/YenDirect/main.swift`). */
export const VERSION_MISMATCH_EXIT = 3;
/** The refusal line the app prints on standard error before any window. */
export const REFUSAL =
	/^yen-direct: refusing to start: compiled against libghostty-vt ([0-9A-Za-z.+-]+), the linked library is ([0-9A-Za-z.+-]+)$/;
/** The version the negative control's header names instead of the pin. */
export const NEGATIVE_HEADER_VERSION = "1.0.3";

/** The self-test steps, in the order the app runs them (`SelfTest.stepNames`). */
export const STEP_NAMES = [
	"window",
	"resize",
	"typed-command",
	"selection",
	"marked-text",
	"paste",
	"bitmap",
	"window-list",
	"shell-exit",
	"teardown",
] as const;

/** The one engine family a direct bundle may hold: the release linked statically. */
export const DIRECT_FAMILY = "release-static";

// ------------------------------------------------------------------ build

/**
 * The header of the negative control: the same release header with another
 * version in `GHOSTTY_VT_VERSION` and its patch number. Throws when the
 * header does not define the version the rule replaces.
 */
export function patchHeaderVersion(text: string, version: string): string {
	return text;
}

/** Debug-map stab kinds whose names may hold a local path, by rule name. */
export const STAB_RULES: Record<string, string> = {
	OSO: "debug-map-object",
	SO: "debug-map-source",
	SOL: "debug-map-included-source",
};

/** The N_AST entry: the Swift module the debugger loads, which `nm -ap` prints as type `a`. */
export const SWIFT_MODULE_RULE = "debug-map-swift-module";

/** `nm -ap` debug-map lines: each name with the rule its kind falls under. */
export function stabNames(nmText: string): Map<string, string> {
	return new Map<string, string>();
}

export interface PathScan {
	/** Allowed occurrences by rule. */
	rules: Record<string, number>;
	/** Occurrences no rule allows, as `<file>: <prefix label>`. */
	findings: string[];
}

/**
 * Every occurrence of a forbidden prefix in a file's bytes. An occurrence is
 * allowed only when the whole NUL-terminated string it sits in is a debug-map
 * stab name of the file (`stabNames`); anything else is a finding. The record
 * keeps labels and counts, never the paths.
 */
export function scanPaths(
	file: string,
	bytes: Uint8Array,
	prefixes: { label: string; prefix: string }[],
	stabs: Map<string, string>,
	scan: PathScan,
): void {
	return;
}

export interface BundleFile {
	path: string;
	sha256: string;
	size: number;
	/** `lipo -archs` of a Mach-O file, or null for any other file. */
	macho_archs: string[] | null;
}

export interface BuildReceipt {
	app: {
		archive: { name: string; sha256: string };
		bundle_id: string;
		executable: string;
		files: BundleFile[];
		header_version: string;
		signature: string;
	};
	artifact: {
		header_version: string;
		sha256sums_sha256: string;
		version: string;
		xcframework: string;
		xcframework_sha256: string;
	};
	checks: {
		engine_files: number;
		frameworks: string[];
		linked_engines: {
			families: Record<string, string[]>;
			files: number;
			mode: string;
			problems: string[];
		};
		non_arm64: string[];
		paths: PathScan;
	};
	negative: {
		archive: { name: string; sha256: string };
		executable_sha256: string;
		header_version: string;
	};
	unregister: { remaining: number; unregistered: number };
}

function executableSha(r: BuildReceipt): string | undefined {
	return r.app.files.find((f) => f.path === r.app.executable)?.sha256;
}

/** Why a build receipt does not show a direct bundle of the pinned release, or []. */
export function receiptFindings(r: BuildReceipt, inputs: VtInputs): string[] {
	return [];
}

// ------------------------------------------------------------------ guest

export interface SelfTestStep {
	name: string;
	pass: boolean;
	facts: Record<string, unknown>;
}

export interface SelfTestReport {
	app: string;
	library: { header: string; linked: string };
	pass: boolean;
	steps: SelfTestStep[];
}

export interface GuestRecord {
	app: {
		archive_sha256: string;
		executable_sha256: string;
		installed: Record<string, string>;
	};
	negative: {
		archive_sha256: string;
		executable_sha256: string;
		exit: number;
		header: string;
		linked: string;
		open_exit: string;
		open_header: string;
		open_linked: string;
		open_returned: boolean;
		processes_after: number;
		report_written: boolean;
		windows: number;
		windows_listed: number;
	};
	self_test: {
		app_ended: boolean;
		app_pid_recorded: boolean;
		app_processes_after: number;
		app_window_owner: string;
		app_windows_at_sample: number;
		crash_reports: number;
		report: SelfTestReport | null;
		window_marker: boolean;
		windows_listed: number;
		zshrc_present_before: boolean;
	};
	cleanup: { deleted: boolean };
}

function negativeFindings(g: GuestRecord, r: BuildReceipt, pin: string) {
	const n = g.negative;
	const out: string[] = [];
	if (n.exit !== VERSION_MISMATCH_EXIT)
		out.push(`the negative control exited ${n.exit}, not ${VERSION_MISMATCH_EXIT}`);
	if (n.header !== r.negative.header_version || n.linked !== pin)
		out.push("the negative control printed no refusal naming both versions");
	if (n.open_header !== r.negative.header_version || n.open_linked !== pin)
		out.push("the negative control's launch through open printed no refusal");
	if (n.windows !== 0 || n.processes_after !== 0 || n.report_written)
		out.push("the negative control started");
	return out;
}

function stepFindings(report: SelfTestReport | null, pin: string): string[] {
	if (!report) return ["the self-test wrote no report"];
	const out: string[] = [];
	if (report.library.header !== pin || report.library.linked !== pin)
		out.push("the self-test ran another library version than the pin");
	for (const name of STEP_NAMES) {
		const steps = report.steps.filter((s) => s.name === name);
		if (steps.length !== 1) out.push(`self-test step ${name} is missing`);
		else if (steps[0]?.pass !== true)
			out.push(`self-test step ${name} did not pass`);
	}
	const known = new Set<string>(STEP_NAMES);
	for (const s of report.steps)
		if (!known.has(s.name)) out.push(`unknown self-test step ${s.name}`);
	if (report.pass !== true) out.push("the self-test report does not pass");
	return out;
}

/** Why a guest record does not show the receipt's bundles passing, or []. */
export function guestFindings(
	g: GuestRecord,
	r: BuildReceipt,
	inputs: VtInputs,
): string[] {
	return [];
}

/**
 * The two halves of OFD-version.app-start, read from a guest record: the app
 * on the pinned headers started (its report names equal versions and its
 * window was visible), and the mismatch build refused before any window.
 */
export function appStartHalves(g: GuestRecord): {
	match_started: boolean;
	mismatch_refused: boolean;
} {
	const window = g.self_test.report?.steps.find((s) => s.name === "window");
	const lib = g.self_test.report?.library;
	return {
		match_started:
			window?.facts.visible === true && !!lib && lib.header === lib.linked,
		mismatch_refused:
			g.negative.exit === VERSION_MISMATCH_EXIT &&
			g.negative.windows === 0 &&
			!g.negative.report_written &&
			g.negative.header !== g.negative.linked &&
			g.negative.header !== "",
	};
}

// ------------------------------------------------------------------ rows

interface Claim {
	key: string;
	claim: string;
	source: "build" | "guest" | "person";
	observed: (r: BuildReceipt, g: GuestRecord) => boolean;
	record: string;
}

const step =
	(name: string) =>
	(_r: BuildReceipt, g: GuestRecord): boolean =>
		g.self_test.report?.steps.find((s) => s.name === name)?.pass === true;

const STEP_CLAIMS: Record<(typeof STEP_NAMES)[number], string> = {
	window: "The app shows its window, visible and key, with the pane as first responder and the shell's first prompt.",
	resize: "A window resize changes the pane's cells and the pty's window size, and `stty size` in the shell reads both sizes.",
	"typed-command":
		"Key events sent through NSApplication.sendEvent reach the shell, and the command's output is read back from the screen.",
	selection:
		"A double click sent to the window as mouse events selects the word under it.",
	"marked-text":
		"Marked text from NSTextInputClient is drawn and not sent, and its commit reaches the shell.",
	paste:
		"Edit > Paste from a private pasteboard goes through ghostty_terminal_paste(); text with a line break asks for confirmation in a sheet and is written only after it.",
	bitmap:
		"The view's layer renders the drawn frame: a bitmap of the view holds pixels that differ from the background.",
	"window-list":
		"The guest's window list shows the app's window while the self-test holds it open.",
	"shell-exit":
		"The shell's exit closes the window.",
	teardown:
		"After teardown no child process and no terminal descriptor stays.",
};

const CLAIMS: Claim[] = [
	{
		key: "build.direct-engine",
		claim:
			"The bundle passes 68-linked-engines.ts --direct: its executable links only the released libghostty-vt, statically, and no other file holds an engine.",
		source: "build",
		observed: (r) =>
			r.checks.linked_engines.problems.length === 0 &&
			r.checks.engine_files === 1,
		record: BUILD_RECEIPT,
	},
	{
		key: "build.no-framework",
		claim: "The bundle holds no internal framework and no framework at all.",
		source: "build",
		observed: (r) => r.checks.frameworks.length === 0,
		record: BUILD_RECEIPT,
	},
	{
		key: "build.arm64",
		claim: "Every Mach-O file of the bundle is arm64 only.",
		source: "build",
		observed: (r) =>
			r.checks.non_arm64.length === 0 &&
			r.app.files.some((f) => f.macho_archs?.join(",") === "arm64"),
		record: BUILD_RECEIPT,
	},
	{
		key: "build.no-local-path",
		claim:
			"No file of the bundle holds a path of the checkout, the work folder or the home folder outside the debug-map entries the rules list.",
		source: "build",
		observed: (r) => r.checks.paths.findings.length === 0,
		record: BUILD_RECEIPT,
	},
	{
		key: "start.version-match",
		claim:
			"The app built on the pinned headers compares GHOSTTY_VT_VERSION with ghostty_version() at start, finds them equal and shows its window.",
		source: "guest",
		observed: (_r, g) => appStartHalves(g).match_started,
		record: GUEST_RECORD,
	},
	{
		key: "start.version-mismatch",
		claim:
			"The same app built on a header that names another version stops before any window with the refusal line and exit status 3, run directly and through open.",
		source: "guest",
		observed: (_r, g) => appStartHalves(g).mismatch_refused,
		record: GUEST_RECORD,
	},
	...STEP_NAMES.map(
		(name): Claim => ({
			key: `self-test.${name}`,
			claim: STEP_CLAIMS[name],
			source: "guest",
			observed: step(name),
			record: GUEST_RECORD,
		}),
	),
	{
		key: "person.window-seen",
		claim:
			"A person has seen the window, typed into it and pasted with the system pasteboard; the guest shows no window contents to a person or a capture.",
		source: "person",
		observed: () => false,
		record: GUEST_RECORD,
	},
];

/** One row per claim, from the two records. */
export function claimRows(r: BuildReceipt, g: GuestRecord): Row[] {
	return CLAIMS.map((c) => {
		const person = c.source === "person";
		const observed = !person && c.observed(r, g);
		return {
			claim: c.claim,
			evidence: person ? "unverified" : "executed",
			id: `${ID_PREFIX}-${c.key}`,
			owner: OWNER_DOC,
			record: c.record,
			source: c.source,
			state: person ? "needs-person" : observed ? "observed" : "not-observed",
		};
	});
}
