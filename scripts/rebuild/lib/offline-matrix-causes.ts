// Why an offline matrix test fails on 1.313's files
// (`_docs/16-rebuild.md` → Offline rows on both builds): each entry names one
// test and the change after 1.313 that the test covers. A failure with no
// entry, and an entry whose test does not fail, each fail the check.

import type { ReleaseCause } from "./offline-matrix";

const NOTICES = "tests/171-third-party-notices.test.ts";
const NOTICES_CAUSE =
	"1.313's notice file has no section for bash-preexec, which the shell integration bundles; the section came after 1.313, and the test requires it.";

const SHELL = "tests/259-shell-integration-contracts.test.ts";
const S2 = "tests/75-ide-s2-controls.test.ts";
const IDE = "tests/265-ide-project-contracts.test.ts";
const BASH =
	"yen-terminal/customizations/shell-integration/bash/yen-integration.bash";
const ZSH =
	"yen-terminal/customizations/shell-integration/zsh/yen-integration.zsh";

/** Why 1.313's exit hook of one shell leaves a running detect (BDF-app.detect-left-at-exit). */
const detectAtExit = (file: string) =>
	`1.313's ${file} signals only the subshell that starts a detect, so the detect's CLI outlives a folder change and the shell's exit (BDF-app.detect-left-at-exit); the change after 1.313 in that file makes the detect lead a process group of its own and signals that group, so the CLI and its programs end and the user's traps, hooks and exit status stay, and the test requires it.`;

/** Why 1.313's prompt of one shell drops a detect result that lands during its check; no baseline-defect row names it. */
const applyRace = (file: string) =>
	`1.313's ${file} reads the detect's result file before it checks that the detect has ended, so a result that lands during the check is removed and not applied; the change after 1.313 in that file checks first, and the test requires it. No baseline-defect row names this defect.`;

const PYTHON3 =
	"1.313's yen-cli/lib/ide/verify-test.sh and yen-cli/lib/ide/common.sh use python3 for their own work before they look at the project, so without python3 `yen ide verify` and `yen ide test` fail before they can name missing-python (BDF-app.ide-needs-python3); the change after 1.313 in those two files names missing-python and checks the watch interval in the shell, and the test requires it.";

const DEBUG =
	"1.313's yen-cli/lib/ide/debugger.sh and yen-cli/lib/ide/debug-targets.sh record an empty process ID for a debugger in the foreground, so `yen ide debug status` in a second shell calls it stale and `debug stop` cannot end it (BDF-app.debug-start-reads-stale); the change after 1.313 in those two files gives the debugger the process ID of the subshell that records the launching state, so status reads it as running and stop ends it, and the test requires it.";

const SERVER = "tests/267-ide-server-contracts.test.ts";

/** Why 1.313 fails the tests of the limit for a language server's first answer; no baseline-defect row names it. */
const LSP_INIT =
	"1.313's yen-cli/lib/ide/lsp.sh waits a fixed 8 seconds for the language server's first answer and has no YEN_IDE_LSP_INIT_TIMEOUT; the change after 1.313 in that file reads the limit from YEN_IDE_LSP_INIT_TIMEOUT in whole seconds from 1 to 3600, falls back to 8 for any other value and waits for the start as long as the limit, and the test requires it. No baseline-defect row names this.";

const UPDATE = "tests/47-update-signature-gate.test.ts";
const ALIAS = "tests/51-cli-alias-parity.test.ts";
const COMMANDS = "tests/258-cli-command-contracts.test.ts";

/** Why 1.313's CLI keeps a copy's files in the release folder (BDF-app.copies-share-release-folder). */
const OWN_FOLDER = (file: string, what: string) =>
	`1.313's ${file} names $HOME/Library/Application Support/com.yenchat.yen for ${what} whatever bundle the CLI runs from; the change after 1.313 names the folder of the bundle's own CFBundleIdentifier when it is a plain identifier (yen_app_support_dir in yen-cli/lib/common.sh), and the test requires it from a copy (BDF-app.copies-share-release-folder).`;

export const RELEASE_CAUSES: ReleaseCause[] = [
	{
		cause: NOTICES_CAUSE,
		file: NOTICES,
		test: "engine and framework components > every third-party file in the engine's resource tree has a license, pinned to its digest",
	},
	{
		cause: NOTICES_CAUSE,
		file: NOTICES,
		test: "engine and framework components > the notice carries every shipped component at its current pin",
	},
	{
		cause: `1.313's ${BASH} and ${ZSH} let the second hang-up of a closing terminal interrupt or skip the exit hook that removes the detect files (BDF-app.detect-file-left-at-hang-up); the change after 1.313 in both files removes them in a subshell that ignores the hang-up, and the test requires it in both shells.`,
		file: SHELL,
		test: "a second hang-up while detect files are removed > leaves none in zsh or bash",
	},
	{
		cause: detectAtExit(BASH),
		file: SHELL,
		test: "bash > ends a detect that still runs when the folder changes, and keeps the newer one",
	},
	{
		cause: detectAtExit(BASH),
		file: SHELL,
		test: "bash > ends a detect that still runs when the shell exits",
	},
	{
		cause: detectAtExit(BASH),
		file: SHELL,
		test: "bash > keeps the user's traps, exit hooks and exit status when it ends a detect",
	},
	{
		cause: detectAtExit(ZSH),
		file: SHELL,
		test: "zsh > ends a detect that still runs when the folder changes, and keeps the newer one",
	},
	{
		cause: detectAtExit(ZSH),
		file: SHELL,
		test: "zsh > ends a detect that still runs when the shell exits",
	},
	{
		cause: detectAtExit(ZSH),
		file: SHELL,
		test: "zsh > keeps the user's traps, exit hooks and exit status when it ends a detect",
	},
	{
		cause: applyRace(BASH),
		file: S2,
		test: "IDE S2 controls > bash shell detect applies a result that lands while the prompt checks the detect",
	},
	{
		cause: applyRace(ZSH),
		file: S2,
		test: "IDE S2 controls > zsh shell detect applies a result that lands while the prompt checks the detect",
	},
	{
		cause: DEBUG,
		file: IDE,
		test: "debug start > a debugger in the foreground reads as running",
	},
	{
		cause: DEBUG,
		file: IDE,
		test: "debug start > debug stop in a second shell ends the debugger in the foreground",
	},
	{
		cause:
			"1.313's yen-cli/lib/ide/quality.sh drops a plan step that has no file before it counts the files, so `yen ide lint run --changed` with no file the linter reads is blocked as scope-unavailable instead of nothing to do (BDF-app.changed-files-no-match); the change after 1.313 in that file keeps the step, and the test requires it.",
		file: IDE,
		test: "fmt, lint and fix say why nothing ran > changed files that the linter does not read are nothing to do",
	},
	{
		cause: PYTHON3,
		file: IDE,
		test: "verify and test > a watch interval is a number of seconds above zero, also without python3",
	},
	{
		cause: PYTHON3,
		file: IDE,
		test: "verify and test > name missing-python on a Mac without python3",
	},
	{
		cause: PYTHON3,
		file: IDE,
		test: "verify and test > reject a zero watch interval without python3",
	},
	{
		cause: LSP_INIT,
		file: SERVER,
		test: "a language server > fails the start when the server does not answer within YEN_IDE_LSP_INIT_TIMEOUT",
	},
	{
		cause: LSP_INIT,
		file: SERVER,
		test: "a language server > waits for the server's first answer as long as YEN_IDE_LSP_INIT_TIMEOUT says",
	},
	{
		cause: LSP_INIT,
		file: SERVER,
		test: "the limit for the server's first answer > falls back to the 8-second default when a fraction",
	},
	{
		cause: LSP_INIT,
		file: SERVER,
		test: "the limit for the server's first answer > falls back to the 8-second default when a leading zero",
	},
	{
		cause: LSP_INIT,
		file: SERVER,
		test: "the limit for the server's first answer > falls back to the 8-second default when a space",
	},
	{
		cause: LSP_INIT,
		file: SERVER,
		test: "the limit for the server's first answer > falls back to the 8-second default when above 3600",
	},
	{
		cause: LSP_INIT,
		file: SERVER,
		test: "the limit for the server's first answer > falls back to the 8-second default when empty",
	},
	{
		cause: LSP_INIT,
		file: SERVER,
		test: "the limit for the server's first answer > falls back to the 8-second default when far above 3600",
	},
	{
		cause: LSP_INIT,
		file: SERVER,
		test: "the limit for the server's first answer > falls back to the 8-second default when negative",
	},
	{
		cause: LSP_INIT,
		file: SERVER,
		test: "the limit for the server's first answer > falls back to the 8-second default when not a number",
	},
	{
		cause: LSP_INIT,
		file: SERVER,
		test: "the limit for the server's first answer > falls back to the 8-second default when unset",
	},
	{
		cause: LSP_INIT,
		file: SERVER,
		test: "the limit for the server's first answer > falls back to the 8-second default when zero",
	},
	{
		cause: LSP_INIT,
		file: SERVER,
		test: "the limit for the server's first answer > takes 1 whole seconds",
	},
	{
		cause: LSP_INIT,
		file: SERVER,
		test: "the limit for the server's first answer > takes 3600 whole seconds",
	},
	{
		cause: LSP_INIT,
		file: SERVER,
		test: "the limit for the server's first answer > takes 60 whole seconds",
	},
	{
		cause: OWN_FOLDER("yen-cli/commands/core/update", "update-seen-version"),
		file: UPDATE,
		test: "yen update keeps its trusted version in the folder of its own bundle > a copy's CLI writes update-seen-version under the copy's identifier, not com.yenchat.yen",
	},
	{
		cause:
			"1.313's yen-cli/commands/core/web defines its own target lookup and never calls yen_own_executable_path; the change after 1.313 moves the lookup of the bundle's own executable into yen-cli/lib/common.sh, which `yen web` and `yen reload` share, and the test requires the web command to call it.",
		file: ALIAS,
		test: "CLI alias parity guards > web command exposes the native browser command contract",
	},
	{
		cause:
			"1.313's yen-cli/commands/core/web posts YEN_WEB_TARGET_EXECUTABLE_PATH as given, so a path through a symlink is acknowledged by that path; the change after 1.313 resolves the named executable to its physical path before it posts, and the test requires the physical path. No baseline-defect row names this.",
		file: ALIAS,
		test: "CLI alias parity guards > web command keeps schema-one fallback and explicit target override",
	},
	{
		cause: OWN_FOLDER(
			"yen-cli/commands/core/config",
			"the config.yen it shows and resets",
		),
		file: COMMANDS,
		test: "yen config > a copy's reset and guidance use its own bundle's folder, never the release folder or YEN_CONFIG_PATH",
	},
	{
		cause: OWN_FOLDER(
			"yen-cli/commands/core/config",
			"the config.yen it shows",
		),
		file: COMMANDS,
		test: "yen config > an identifier that is not a plain bundle identifier names the release folder",
	},
];
