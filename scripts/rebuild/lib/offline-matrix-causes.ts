// Why an offline matrix test fails on 1.313's files
// (`_docs/16-rebuild.md` → Offline rows on both builds): each entry names one
// test and the change after 1.313 that the test covers. A failure with no
// entry, and an entry whose test does not fail, each fail the check.

import type { ReleaseCause } from "./offline-matrix";

const NOTICES = "tests/171-third-party-notices.test.ts";
const NOTICES_CAUSE =
	"1.313's notice file has no section for bash-preexec, which the shell integration bundles; the section came after 1.313, and the test requires it.";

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
