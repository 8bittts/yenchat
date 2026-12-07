// The direct pane app (`_docs/16-rebuild.md` → Direct pane app): the names
// the build and the guest run share, the rules that judge the committed build
// receipt and guest record offline, and the rows that record each claim.
// Pure functions, so tests/233 and tests/234 run every rule on fixtures.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, type Row, sha256 } from "../../lib/rebuild-data";
import { PACKAGE_DIR, readSources, type VtInputs } from "./vt-pane-run";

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
	const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
	if (!m) throw new Error(`${version} is not major.minor.patch`);
	const define = /#define\s+GHOSTTY_VT_VERSION\s+"[^"]*"/;
	const patch = /#define\s+GHOSTTY_VT_VERSION_PATCH\s+\d+/;
	if (!define.test(text) || !patch.test(text))
		throw new Error("the header defines no GHOSTTY_VT_VERSION to replace");
	return text
		.replace(define, `#define GHOSTTY_VT_VERSION "${version}"`)
		.replace(patch, `#define GHOSTTY_VT_VERSION_PATCH ${m[3]}`);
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
	const out = new Map<string, string>();
	for (const line of nmText.split("\n")) {
		const m = /^[0-9a-f]+ - [0-9a-f]{2} [0-9a-f]{4}\s+(\S+) (.+)$/.exec(line);
		const rule = m ? STAB_RULES[m[1] as string] : undefined;
		if (m && rule) out.set(m[2] as string, rule);
		const ast = /^0+ a (\/.+\.swiftmodule)$/.exec(line);
		if (ast) out.set(ast[1] as string, SWIFT_MODULE_RULE);
	}
	return out;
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
	const buf = Buffer.from(bytes);
	for (const { label, prefix } of prefixes) {
		const needle = Buffer.from(prefix, "utf8");
		let at = buf.indexOf(needle);
		while (at >= 0) {
			const { text, end } = enclosingString(buf, at);
			const rule = stabs.get(text);
			if (rule) scan.rules[rule] = (scan.rules[rule] ?? 0) + 1;
			else scan.findings.push(`${file}: ${label}`);
			at = buf.indexOf(needle, end);
		}
	}
}

/** The NUL-terminated string that holds byte `at`, and the offset of its end. */
function enclosingString(
	buf: Buffer,
	at: number,
): { text: string; end: number } {
	let start = at;
	while (start > 0 && buf[start - 1] !== 0) start -= 1;
	let end = at;
	while (end < buf.length && buf[end] !== 0) end += 1;
	return { text: buf.subarray(start, end).toString("utf8"), end };
}

export interface BundleFile {
	path: string;
	sha256: string;
	size: number;
	/** `lipo -archs` of a Mach-O file, or null for any other file. */
	macho_archs: string[] | null;
}

/** The two packages the build stages, compiles and bundles. */
export const SOURCE_PACKAGES = [PACKAGE_DIR, APP_PACKAGE] as const;
/** The bundle template the build copies into the app as is. */
export const BUNDLE_TEMPLATE = "bundle/Info.plist";

/** Each staged package's digest, by package folder. */
export type SourceDigests = Record<string, string>;

/**
 * The digest of one package's compiled and bundled bytes: its Swift, C and
 * header files, as 93-vt-pane-run.ts digests yen-vt, plus the bundle
 * template when the package has one. Build output folders do not count.
 */
export function packageDigest(root: string, pkg: string): string {
	const files = readSources(root, pkg);
	const template = join(root, pkg, BUNDLE_TEMPLATE);
	if (existsSync(template))
		files[`${pkg}/${BUNDLE_TEMPLATE}`] = readFileSync(template, "utf8");
	return sha256(canonicalJson(files));
}

/** The digest of each package under `root`. */
export function packageDigests(root: string): SourceDigests {
	return Object.fromEntries(
		SOURCE_PACKAGES.map((pkg) => [pkg, packageDigest(root, pkg)]),
	);
}

/** The finding for a receipt built from other sources of `pkg` than the tree's. */
export function sourcesFinding(pkg: string): string {
	return `the receipt was built from other ${pkg} sources than the tree's; run 78-direct-app.ts again`;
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
	/** The digest of each staged package, from the staged copies. */
	sources: SourceDigests;
	unregister: { remaining: number; unregistered: number };
}

function executableSha(r: BuildReceipt): string | undefined {
	return r.app.files.find((f) => f.path === r.app.executable)?.sha256;
}

function pinFindings(r: BuildReceipt, inputs: VtInputs): string[] {
	const same =
		r.artifact.version === inputs.version &&
		r.artifact.xcframework_sha256 === inputs.xcframework.sha256 &&
		r.artifact.header_version === inputs.version &&
		r.app.header_version === inputs.version;
	return same
		? []
		: ["the receipt is of another pin than yen-vt/vt-inputs.json"];
}

function bundleFindings(r: BuildReceipt): string[] {
	const out: string[] = [];
	if (r.app.bundle_id !== BUNDLE_ID) out.push(`bundle id ${r.app.bundle_id}`);
	if (r.app.executable !== EXECUTABLE_PATH || !executableSha(r))
		out.push("the receipt names no main executable");
	if (r.app.signature !== "adhoc") out.push("the bundle is not ad hoc signed");
	if (r.unregister.remaining !== 0)
		out.push("LaunchServices records stay under the work folder");
	return out;
}

function engineFindings(r: BuildReceipt): string[] {
	const { checks } = r;
	const out: string[] = [];
	if (checks.linked_engines.mode !== "direct")
		out.push("the linked-engine check did not run in direct mode");
	for (const p of checks.linked_engines.problems)
		out.push(`linked-engine finding: ${p}`);
	const families = checks.linked_engines.families[EXECUTABLE_PATH] ?? [];
	if (families.length !== 1 || families[0] !== DIRECT_FAMILY)
		out.push(
			`the executable's engine is ${families.join(",") || "none"}, not ${DIRECT_FAMILY}`,
		);
	if (checks.engine_files !== 1)
		out.push(`${checks.engine_files} files hold an engine, not one`);
	for (const f of checks.frameworks) out.push(`framework in the bundle: ${f}`);
	return out;
}

function fileFindings(r: BuildReceipt): string[] {
	const notArm = r.app.files
		.filter(
			(f) => f.macho_archs !== null && f.macho_archs.join(",") !== "arm64",
		)
		.map((f) => f.path);
	return [
		...[...r.checks.non_arm64, ...notArm].map(
			(f) => `Mach-O file not arm64 only: ${f}`,
		),
		...r.checks.paths.findings.map((f) => `local path in ${f}`),
	];
}

function negativeBuildFindings(r: BuildReceipt, inputs: VtInputs): string[] {
	const out: string[] = [];
	if (r.negative.header_version === inputs.version)
		out.push("the negative control's header names the pinned version");
	if (r.negative.executable_sha256 === executableSha(r))
		out.push("the negative control is the same executable");
	return out;
}

/** `receiptFindings` against the packages of the tree at `root`: the judgment `78 --check` and a new build apply. */
export function treeReceiptFindings(
	r: BuildReceipt,
	inputs: VtInputs,
	root: string,
): string[] {
	return receiptFindings(r, inputs, packageDigests(root));
}

/** One finding per package whose receipt digest differs from the tree's. */
function sourceFindings(r: BuildReceipt, tree: SourceDigests): string[] {
	return SOURCE_PACKAGES.filter(
		(pkg) => typeof tree[pkg] !== "string" || r.sources?.[pkg] !== tree[pkg],
	).map(sourcesFinding);
}

/** Why a build receipt does not show a direct bundle of the pinned release, built from the tree's sources, or []. */
export function receiptFindings(
	r: BuildReceipt,
	inputs: VtInputs,
	tree: SourceDigests,
): string[] {
	return [
		...pinFindings(r, inputs),
		...sourceFindings(r, tree),
		...bundleFindings(r),
		...engineFindings(r),
		...fileFindings(r),
		...negativeBuildFindings(r, inputs),
	];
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
		out.push(
			`the negative control exited ${n.exit}, not ${VERSION_MISMATCH_EXIT}`,
		);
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

/** The bundle the guest installed: the receipt's identifier, signed ad hoc, its signature intact. */
function installedFindings(g: GuestRecord): string[] {
	const i = g.app.installed;
	return i.bundle_id === BUNDLE_ID &&
		i.codesign === "verified" &&
		i.signature === "adhoc"
		? []
		: ["the installed bundle is not the ad hoc signed bundle of the receipt"];
}

/**
 * How the run ended, as the guest saw it: the app left by itself with no
 * process and no crash report, and the pane reported no error. The app's
 * steps do not judge the error count, so this rule does.
 */
function endFindings(g: GuestRecord): string[] {
	const s = g.self_test;
	const out: string[] = [];
	if (!s.app_ended || s.app_processes_after !== 0)
		out.push("the app did not end after its self-test");
	if (s.crash_reports !== 0)
		out.push("the guest holds a crash report of the app");
	const teardown = s.report?.steps.find((x) => x.name === "teardown");
	if (s.report && teardown?.facts.pane_errors !== 0)
		out.push("the pane reported an error during the self-test");
	return out;
}

/** Why a guest record does not show the receipt's bundles passing, or []. */
export function guestFindings(
	g: GuestRecord,
	r: BuildReceipt,
	inputs: VtInputs,
): string[] {
	const out: string[] = [];
	if (r.artifact.version !== inputs.version)
		out.push("the build receipt is of another pin than yen-vt/vt-inputs.json");
	if (
		g.app.archive_sha256 !== r.app.archive.sha256 ||
		g.app.executable_sha256 !== executableSha(r)
	)
		out.push("the app digest differs between the build receipt and the guest");
	if (
		g.negative.archive_sha256 !== r.negative.archive.sha256 ||
		g.negative.executable_sha256 !== r.negative.executable_sha256
	)
		out.push(
			"the negative control digest differs between the build receipt and the guest",
		);
	out.push(...installedFindings(g));
	out.push(...negativeFindings(g, r, inputs.version));
	out.push(...stepFindings(g.self_test.report, inputs.version));
	out.push(...endFindings(g));
	if (!g.self_test.app_pid_recorded || g.self_test.app_windows_at_sample < 1)
		out.push("the window list showed no window of the app");
	if (!g.cleanup.deleted) out.push("the guest clone was not deleted");
	return out;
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

function stepFacts(g: GuestRecord, name: string): Record<string, unknown> {
	return g.self_test.report?.steps.find((s) => s.name === name)?.facts ?? {};
}

/** The app was active with a key window, and input took the application's routes. */
function activeRouting(_r: BuildReceipt, g: GuestRecord): boolean {
	const w = stepFacts(g, "window");
	return (
		w.key === true &&
		w.app_active === true &&
		stepFacts(g, "typed-command").key_events_through_window === 0 &&
		stepFacts(g, "selection").route === "window"
	);
}

const STEP_CLAIMS: Record<(typeof STEP_NAMES)[number], string> = {
	window:
		"The app shows its window, visible, with the pane as first responder and the shell's first prompt.",
	resize:
		"A window resize changes the pane's cells and the pty's window size, and `stty size` in the shell reads both sizes.",
	"typed-command":
		"Key events reach the shell through the pane's keyDown, and the command's output is read back from the screen.",
	selection:
		"A double click sent as mouse events selects the word under it, through the window or, when the window is not key, through the view.",
	"marked-text":
		"Marked text from NSTextInputClient is drawn and not sent, and its commit reaches the shell.",
	paste:
		"Edit > Paste from a private pasteboard goes through ghostty_terminal_paste(); text with a line break asks for confirmation in a sheet and is written only after it.",
	bitmap:
		"The view's layer renders the drawn frame: a bitmap of the view holds pixels that differ from the background.",
	"window-list":
		"The guest's window list shows the app's window while the self-test holds it open.",
	"shell-exit": "The shell's exit closes the window.",
	teardown: "After teardown no child process and no terminal descriptor stays.",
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
		key: "guest.active-routing",
		claim:
			"The app became active with its window key, so key events went through NSApplication.sendEvent and the double click through NSWindow.sendEvent.",
		source: "guest",
		observed: activeRouting,
		record: GUEST_RECORD,
	},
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
