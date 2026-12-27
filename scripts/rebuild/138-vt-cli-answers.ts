// bun scripts/rebuild/138-vt-cli-answers.ts [--app <executable>]
// Writes the engine's `+action` answers and theme preview that the Swift tests compare, its help texts and its terminfo entry.
// With --app it writes nothing: it names each case in which that app answers differently.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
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

async function compare(app: string) {
	const [ours, theirs] = [new CliOracle(), new CliOracle(app)];
	try {
		// An app's executable opens a window when no argument names an action.
		const answers = (await ours.all(CLI_CASES)).filter(
			({ status }) => status !== null,
		);
		await theirs.prepare();
		const others = await theirs.all(answers);
		const same = (a: unknown, b: unknown) =>
			JSON.stringify(a) === JSON.stringify(b);
		const differ = answers.flatMap((answer, i) =>
			same(answer, others[i]) ? [] : [[answer, others[i]]],
		);
		console.log(JSON.stringify(differ, null, "\t"));
		console.log(`${answers.length} cases, ${differ.length} differ`);
	} finally {
		ours.close();
		theirs.close();
	}
}

if (import.meta.main) {
	const { values } = parseArgs({ options: { app: { type: "string" } } });
	if (values.app) await compare(values.app);
	else
		for (const [path, text] of Object.entries(await cliFiles()))
			writeFileSync(join(REPO_ROOT, path), text);
}
