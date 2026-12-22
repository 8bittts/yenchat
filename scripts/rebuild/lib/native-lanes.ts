// The native test lanes, read from the scripts that run them, and the captured
// form of one lane run (`_docs/16-rebuild.md` -> Native test record).
// A capture names each executed test identifier with its result.

export type LaneResult = "passed" | "failed" | "skipped" | "expected-failure";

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
const SLICE = "scripts/lib/component-xcode-regression.sh";

/**
 * Why a lane runs only with --dedicated-session: YENTests runs inside the
 * Debug app host, and its suites open windows and panels and make some key.
 */
export const LANE_WINDOWS =
	"opens windows and panels in the Debug app host and makes some key, so a run passes --dedicated-session to accept that the host shows windows while it runs";

/** The native test lanes and where each one is defined; the arguments come from the scripts. */
export const LANES: LaneSpec[] = [
	{
		name: "native-fast",
		command: `bash ${SMOKE} --fast`,
		invocations: [
			{
				script: SMOKE,
				array: "XCODE_TEST_ARGS",
				test_runner_env: ["TEST_RUNNER_YEN_NATIVE_TEST_SOURCE_ROOT"],
			},
		],
	},
	{
		name: "native-component-slice",
		command:
			"YEN_COMPONENT_XCODE_REGRESSION_MODE=always bash scripts/03-verify-components.sh --native-slice-only",
		invocations: [
			{ script: SLICE, array: "XCODE_TEST_ARGS", test_runner_env: [] },
		],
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
					.replace(/^"\$(?:XCODE_PROJECT|YEN_HOST_PROJECT)"$/, HOST_PROJECT)
					.replace(/^"\$REPO_ROOT\/([^"]+)"$/, "$1"),
			);
		}
	}
	return args;
}

/** The invocations of a lane, from the scripts of this checkout. */
export function treeInvocations(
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

/** Why a lane run is not a pass: no passed test, or a test that did not pass or skip. */
export function laneFailures(
	tests: Pick<CapturedTest, "identifier" | "result">[],
): string[] {
	const out = tests
		.filter((t) => t.result === "failed" || t.result === "expected-failure")
		.map((t) => `${t.identifier}: ${t.result}`);
	if (!tests.some((t) => t.result === "passed")) out.push("no test passed");
	return out;
}
