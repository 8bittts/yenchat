// The first prompt's detect file that stays after the shell ends: one fact,
// judged by the CLI records (`guest-cli-check.ts`) and the privacy records
// (`guest-privacy-check.ts`) with this one definition
// (BDF-app.detect-file-left-at-hang-up).

type App = "release" | "candidate";
const APPS: readonly App[] = ["release", "candidate"];

/** The first prompt's detect file of each app, as the temporary folder holds it. */
export const DETECT_FILE: Record<App, string> = {
	release: "DARWIN/T/yen-ide-detect-<n>-1.XXXXXX.env",
	candidate: "DARWIN/T/yen-ide-detect-<n>-1.<r>",
};

/** A detect file under either app's name. */
export const isDetectFile = (path: string): boolean =>
	APPS.some((a) => path === DETECT_FILE[a]);

export const DETECT_LEFT_FACT =
	"1.313 can leave the first prompt's detect file in the temporary folder when the shell ends: a second hang-up can end zsh before its exit hook is done (BDF-app.detect-file-left-at-hang-up). The candidate has the fix, in which zsh and bash remove the file in a subshell that ignores the hang-up and zsh looks again in a second hook (tests/254-detect-file-hang-up.test.ts). So the cause explains 1.313's file only, and a candidate that leaves a detect file under either name after its shell ended is a finding.";

/** Each place, given with its file list after the shell ended, where the candidate left a detect file. */
export const candidateLeft = (
	places: readonly (readonly [string, readonly string[]])[],
): string[] =>
	places
		.filter(([, list]) => list.some(isDetectFile))
		.map(([where]) => `${where}: the candidate left its detect file`);
