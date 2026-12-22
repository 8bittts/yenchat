// The native test lanes, read from the scripts that run them, and the captured
// form of one lane run (`_docs/16-rebuild.md` -> Native test record).
// A capture names each executed test identifier with its result; the compare
// function is the Phase 3 gate: every recorded identifier must pass again.

export const LANE_RESULTS = [
	"passed",
	"failed",
	"skipped",
	"expected-failure",
] as const;
export type LaneResult = (typeof LANE_RESULTS)[number];

export interface Invocation {
	/** The bash array in `script` that holds the xcodebuild arguments. */
	array: string;
	script: string;
	/** Every argument of the array, with the project path made repo-relative. */
	args: string[];
	only_testing: string[];
	/** `TEST_RUNNER_*` variables the lane sets for this invocation. */
	test_runner_env: string[];
}

export interface LaneSpec {
	name: string;
	command: string;
	run_by: string[];
	targets: string[];
	/** Set when the lane can never run unattended. */
	blocked: string | null;
	/** Set when the lane shows windows, so it runs only in a dedicated session. */
	desktop: string | null;
	invocations: { script: string; array: string; test_runner_env: string[] }[];
}

/** One executed identifier in a lane capture. */
export interface CapturedTest {
	framework: "swift-testing" | "xctest";
	target: string;
	suite: string;
	test: string;
	/** `target/suite/test`, the `-only-testing` form. */
	identifier: string;
	result: LaneResult;
	/** Parameterized cases the run reported, or null for a plain test. */
	cases: number | null;
	/** The reason the output gives for a failure or skip; null on a pass. */
	reason: string | null;
}

export interface LaneCapture {
	lane: string;
	tests: CapturedTest[];
}

/** The project that builds the app that ships, and its test bundle. */
export const HOST_PROJECT = "yen-app/YEN.xcodeproj";
const SMOKE = "scripts/native/01-macos-smoke.sh";
// Source-inspected: YENTests runs inside the Debug app host, and its suites
// create Settings, utility, onboarding, browser and terminal windows and
// desktop-level wallpaper panels, some made key.
const WINDOWS =
	"its YENTests suites open windows and panels in the Debug app host and make some key, so a run passes --dedicated-session to accept that the host shows windows while it runs";
const SLICE = "scripts/lib/component-xcode-regression.sh";

/** Arrays that only the reference app's scripts declare. */
const REFERENCE_ONLY = [
	"WEBPREVIEW_COMMAND_TEST_ARGS",
	"XCODE_BROWSER_SETTINGS_TEST_ARGS",
	"XCODE_BROWSER_TEST_ARGS",
];

/**
 * The lanes of the reference app and where each one is defined; the arguments
 * come from the scripts.
 */
export const LANES: LaneSpec[] = [
	{
		name: "native-fast",
		command: `bash ${SMOKE} --fast`,
		run_by: [
			"_docs/05-infrastructure.md#local-build-loops",
			"_docs/09-quality.md#native-test-suite",
		],
		targets: ["YENTests"],
		blocked: null,
		desktop: WINDOWS,
		invocations: [
			{
				script: SMOKE,
				array: "XCODE_TEST_ARGS",
				test_runner_env: ["TEST_RUNNER_YEN_NATIVE_TEST_SOURCE_ROOT"],
			},
		],
	},
	{
		name: "native-browser",
		command: `bash ${SMOKE} --browser`,
		run_by: ["scripts/native/01-macos-smoke.sh (1.313 only, by hand)"],
		targets: ["YENTests"],
		blocked: null,
		desktop: WINDOWS,
		invocations: [
			{ script: SMOKE, array: "XCODE_BROWSER_TEST_ARGS", test_runner_env: [] },
			{
				script: SMOKE,
				array: "XCODE_BROWSER_SETTINGS_TEST_ARGS",
				test_runner_env: [],
			},
		],
	},
	{
		name: "native-component-slice",
		command:
			"YEN_COMPONENT_XCODE_REGRESSION_MODE=always bash scripts/03-verify-components.sh --native-slice-only",
		run_by: [
			".agents/skills/update-yen/SKILL.md (Step 4 pre-build gate, Step 6a)",
			"scripts/03-verify-components.sh",
		],
		targets: ["YENTests"],
		blocked: null,
		desktop: WINDOWS,
		invocations: [
			{ script: SLICE, array: "XCODE_TEST_ARGS", test_runner_env: [] },
			{
				script: SLICE,
				array: "WEBPREVIEW_COMMAND_TEST_ARGS",
				test_runner_env: [],
			},
		],
	},
	{
		name: "native-ui",
		command:
			"TEST_RUNNER_IDE_DISABLED_OS_ACTIVITY_DT_MODE=1 xcodebuild -scheme YEN -only-testing:YENUITests test",
		run_by: ["_docs/09-quality.md#native-test-suite (retired, by hand only)"],
		targets: ["YENUITests"],
		desktop: null,
		blocked:
			"YENUITests drives the real desktop with synthetic input and needs an exclusive session and runner grants; YEN.xctestplan disables it (_docs/09-quality.md).",
		invocations: [],
	},
];

/** The arguments of `NAME=( ... )` in a bash script; the first such array wins. */
export function bashArray(text: string, name: string): string[] {
	const match = new RegExp(`\\b${name}=\\(\\n([\\s\\S]*?)\\n\\s*\\)`).exec(
		text,
	);
	if (!match) throw new Error(`no array ${name}`);
	const args: string[] = [];
	for (const raw of (match[1] ?? "").split("\n")) {
		const line = raw.trim();
		if (!line || line.startsWith("#")) continue;
		for (const token of line.split(/\s+/)) {
			args.push(
				token
					.replace(
						/^"\$XCODE_PROJECT"$/,
						"yen-terminal/ghostty/macos/YEN.xcodeproj",
					)
					.replace(/^"\$YEN_HOST_PROJECT"$/, HOST_PROJECT)
					.replace(/^"\$REPO_ROOT\/([^"]+)"$/, "$1"),
			);
		}
	}
	return args;
}

/** The invocations of a lane, from the script texts at the reference commit. */
export function laneInvocations(
	lane: LaneSpec,
	readScript: (path: string) => string,
): Invocation[] {
	return lane.invocations.map((inv) => {
		const args = bashArray(readScript(inv.script), inv.array);
		return {
			...inv,
			args,
			only_testing: args
				.filter((a) => a.startsWith("-only-testing:"))
				.map((a) => a.slice("-only-testing:".length)),
		};
	});
}

/**
 * The invocations of a lane, from the scripts of this checkout. Both scripts
 * name the host project; the smoke loop holds it in XCODE_PROJECT.
 */
export function treeInvocations(
	lane: LaneSpec,
	readScript: (path: string) => string,
): Invocation[] {
	const kept = lane.invocations.filter((inv) => {
		if (!REFERENCE_ONLY.includes(inv.array)) return true;
		if (readScript(inv.script).includes(`${inv.array}=(`))
			throw new Error(
				`${inv.script} declares ${inv.array}, which this list holds as reference-only`,
			);
		return false;
	});
	if (kept.length === 0)
		throw new Error(`${lane.name} runs only in the reference app`);
	const invocations = laneInvocations({ ...lane, invocations: kept }, (path) =>
		readScript(path).replace(
			/^(\s*-project )"\$XCODE_PROJECT"$/m,
			'$1"$YEN_HOST_PROJECT"',
		),
	);
	return invocations;
}

export interface Comparison {
	missing: string[];
	skipped: string[];
	failed: string[];
	fewer_cases: string[];
	added: string[];
	problems: string[];
}

function emptyComparison(): Comparison {
	return {
		missing: [],
		skipped: [],
		failed: [],
		fewer_cases: [],
		added: [],
		problems: [],
	};
}

function captureProblems(
	recorded: CapturedTest[],
	candidate: LaneCapture,
	lane: string,
): string[] {
	const problems: string[] = [];
	if (candidate.lane !== lane)
		problems.push(`capture is for lane ${candidate.lane}, not ${lane}`);
	if (recorded.length === 0)
		problems.push(`lane ${lane} has no recorded identifiers`);
	if (!Array.isArray(candidate.tests) || candidate.tests.length === 0)
		problems.push(`capture of ${lane} executed no tests`);
	return problems;
}

/** Where one recorded identifier falls short in the candidate, or null. */
function shortfall(
	want: CapturedTest,
	got: CapturedTest | undefined,
): keyof Comparison | null {
	if (!got) return "missing";
	if (got.result === "skipped") return "skipped";
	if (got.result !== "passed") return "failed";
	if ((want.cases ?? 0) > (got.cases ?? 0)) return "fewer_cases";
	return null;
}

/**
 * Where a candidate test the record does not hold as executed falls short, or
 * null. It may pass. It may skip only where the reference run skipped the same
 * identifier for the same reason; any other skip, and any failure, fails.
 */
function unrecordedShortfall(
	got: CapturedTest,
	referenceSkips: Map<string, string | null>,
): keyof Comparison | null {
	if (got.result === "passed") return null;
	if (got.result !== "skipped") return "failed";
	const sameSkip =
		referenceSkips.has(got.identifier) &&
		referenceSkips.get(got.identifier) === got.reason;
	return sameSkip ? null : "skipped";
}

/**
 * Compare a later lane capture with the reference record of that lane.
 * Every recorded identifier must be present and pass, with at least as many
 * parameterized cases. A test the reference run skipped must be present and
 * either pass or skip for the recorded reason. A test the record does not
 * hold may pass, and fails the lane when it fails or skips. An empty capture
 * or a different lane fails outright.
 */
export function compareLane(
	recorded: CapturedTest[],
	candidate: LaneCapture,
	lane: string,
	referenceSkips: Map<string, string | null> = new Map(),
): Comparison {
	const out = emptyComparison();
	out.problems.push(...captureProblems(recorded, candidate, lane));
	const tests = Array.isArray(candidate.tests) ? candidate.tests : [];
	if (tests.length === 0) return out;
	const seen = new Map<string, CapturedTest>();
	for (const test of tests) {
		if (seen.has(test.identifier))
			out.problems.push(`duplicate identifier ${test.identifier}`);
		seen.set(test.identifier, test);
	}
	for (const want of recorded) {
		const gap = shortfall(want, seen.get(want.identifier));
		if (gap) out[gap].push(want.identifier);
	}
	const known = new Set(recorded.map((t) => t.identifier));
	addUnrecorded(out, seen, known, referenceSkips);
	for (const list of Object.values(out)) list.sort();
	return out;
}

/** Judge the reference skips and the candidate tests the record does not hold. */
function addUnrecorded(
	out: Comparison,
	seen: Map<string, CapturedTest>,
	known: Set<string>,
	referenceSkips: Map<string, string | null>,
): void {
	const unrecorded = [...seen].filter(([id]) => !known.has(id));
	out.missing.push(
		...[...referenceSkips.keys()].filter(
			(id) => !known.has(id) && !seen.has(id),
		),
	);
	for (const [id, got] of unrecorded) {
		const gap = unrecordedShortfall(got, referenceSkips);
		if (gap) out[gap].push(id);
	}
	out.added = unrecorded
		.map(([id]) => id)
		.filter((id) => !referenceSkips.has(id));
}

export function comparisonFails(c: Comparison): boolean {
	return (
		c.missing.length +
			c.skipped.length +
			c.failed.length +
			c.fewer_cases.length +
			c.problems.length >
		0
	);
}
