import assert from "node:assert/strict";
import { ACTIONS } from "./vt-cli-cases";
import type { CliOracle } from "./vt-cli-oracle";
import { configFields } from "./vt-config-keys";

export const HELP_FILE = "yen-vt/Sources/YenVT/CLIHelpText.swift";

const MARK = ">>> ";

/** yen.chat has no configuration reference, so its manual answers. */
export const GUIDE_LINK = {
	engine: /https:\/\/yen\.chat\/docs\/config(\/reference)?/g,
	yen: "https://yen.chat/#guide",
};

/** YEN has no crash handler of its own, so this help differs from the engine's. */
export const CRASH_HELP = {
	engine: `The \`crash-report\` command is used to inspect and send crash reports.

When executed without any arguments, this will list existing crash reports.

This command currently only supports listing crash reports. Viewing
and sending crash reports is unimplemented and will be added in the future.`,
	yen: `The \`crash-report\` command lists the crash reports of YEN on this Mac.

macOS writes them to \`~/Library/Logs/DiagnosticReports\`. The records of
earlier YEN versions are in \`~/.local/state/yen/crash\`.`,
};

// Only the reference engine supplies these paragraphs. Keep unrelated help byte-for-byte.
const linkDescriptions = [
	[
		"Match a regular expression against the terminal text and associate clicking\nit with an action. This can be used to match URLs, file paths, etc. Actions\ncan be opening using the system opener (e.g. `open` or `xdg-open`) or\nexecuting any arbitrary binding action.\n\nLinks that are configured earlier take precedence over links that are\nconfigured later.\n\nA default link that matches a URL and opens it in the system opener always\nexists. This can be disabled using `link-url`.\n\nTODO: This can't currently be set!",
		"Custom link rules are unsupported.\nUse `link-url` to control built-in URL matching.",
	],
	[
		"Enable URL matching. URLs are matched on hover with control (Linux) or\ncommand (macOS) pressed and open using the default system application for\nthe linked URL.\n\nThe URL matcher is always lowest priority of any configured links (see\n`link`). If you want to customize URL matching, use `link` and disable this.",
		"Enable built-in URL matching. Hold Command and click a URL to open it\nin the default application. Set `link-url = false` to disable matching.",
	],
] as const;

export function linkHelp(original: string) {
	let text = original;
	for (const [engine, yen] of linkDescriptions) {
		for (const prefix of ["# ", ""]) {
			const lines = (value: string) =>
				value
					.split("\n")
					.map((line) => prefix + line)
					.join("\n");
			text = text.replace(lines(engine), lines(yen));
		}
	}
	return text;
}

function section(name: string, entries: [name: string, text: string][]) {
	const text = entries
		.map(([key, text]) => `${MARK}${key}\n${text && `${text}\n`}`)
		.join("");
	assert(!text.includes('"""##'), "The help text ends its own literal");
	assert.equal(text.split(`${MARK}`).length - 1, entries.length);
	return `    static let ${name} = ##"""\n${text}"""##\n`;
}

/** `# text` lines, then `key = value` lines, for each setting that prints a value. */
function shownOptions(text: string) {
	const entries = new Map<string, string>();
	let help: string[] = [];
	for (const line of text.split("\n")) {
		if (line.startsWith("# ")) help.push(line.slice(2));
		const key = line.match(/^([a-z][a-z0-9-]*) = /)?.[1];
		if (key && !entries.has(key)) entries.set(key, help.join("\n"));
		if (key || line === "") help = [];
	}
	return entries;
}

/** The engine's own help texts, which the reader of `CLIHelp.swift` splits again. */
export async function helpText(oracle: CliOracle) {
	const env = { YEN_CLI_SUPPORT_ACTIONS: "1", YEN_CLI_INTERNAL_ACTIONS: "1" };
	const ask = async (...args: string[]) => {
		const answer = await oracle.run({ args, env });
		assert.equal(answer.status, 0, `${args} failed: ${answer.err}`);
		return answer.out;
	};
	const actions: [string, string][] = [];
	for (const name of ACTIONS) {
		if (name === "version" || name === "help") actions.push([name, ""]);
		else
			actions.push([
				name,
				(await ask(`+${name}`, "--help")).replace(/\n$/, ""),
			]);
	}
	const explain = async (kind: string, name: string) => {
		const args = ["+explain-config", `--${kind}=${name}`];
		const answer = await oracle.run({ args });
		return answer.status === 0 ? answer.out.replace(/\n$/, "") : "";
	};
	const shown = shownOptions(await ask("+show-config", "--default", "--docs"));
	const settings: [string, string][] = [];
	for (const { key } of configFields())
		settings.push([key, shown.get(key) ?? (await explain("option", key))]);
	const names = (await ask("+list-actions")).trim().split("\n");
	const texts: [string, string][] = [];
	for (const name of names) texts.push([name, await explain("keybind", name)]);
	return [
		"// Written by scripts/rebuild/138-vt-cli-answers.ts from the engine's own output. Do not edit.",
		"enum CLIHelpText {",
		section("actions", actions),
		section("options", settings),
		section("bindings", texts),
		"}\n",
	].join("\n");
}
