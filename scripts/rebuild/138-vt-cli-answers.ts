// bun scripts/rebuild/138-vt-cli-answers.ts
// Writes the engine's `+action` answers and theme preview that the Swift tests compare, its help texts and its terminfo entry.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT } from "./lib/host";
import { CLI_CASES } from "./lib/vt-cli-cases";
import { HELP_FILE, helpText } from "./lib/vt-cli-help";
import { CliOracle } from "./lib/vt-cli-oracle";
import { TERMINFO_FILE, terminfoText } from "./lib/vt-cli-ssh-cases";
import { themePreview } from "./lib/vt-theme-preview";

export const CLI_ANSWERS_FILE = "yen-vt/Tests/YenVTTests/CLIAnswers.json";
export const THEME_PREVIEW_FILE = "yen-vt/Tests/YenVTTests/ThemePreview.json";

/** The committed files, by path. */
export async function cliFiles() {
	const oracle = new CliOracle();
	try {
		await oracle.prepare();
		const answers = await oracle.all(CLI_CASES);
		return {
			[CLI_ANSWERS_FILE]: `${JSON.stringify(answers, null, "\t")}\n`,
			[THEME_PREVIEW_FILE]: `${JSON.stringify(await themePreview(oracle), null, "\t")}\n`,
			[HELP_FILE]: await helpText(oracle),
			[TERMINFO_FILE]: terminfoText(answers),
		};
	} finally {
		oracle.close();
	}
}

if (import.meta.main)
	for (const [path, text] of Object.entries(await cliFiles()))
		writeFileSync(join(REPO_ROOT, path), text);
