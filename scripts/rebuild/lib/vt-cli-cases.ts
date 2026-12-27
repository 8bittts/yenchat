/** One run of the app's executable in a private home. `$HOME` stands for that home everywhere. */
export interface CliCase {
	args: string[];
	env?: Record<string, string>;
	/** Files below the home, written before the run. */
	files?: Record<string, string>;
	/** Files below the home whose text after the run belongs to the answer. */
	read?: string[];
}

const run = (line: string, more: Omit<CliCase, "args"> = {}): CliCase => ({
	args: line.split(" ").filter(Boolean),
	...more,
});

const support = { YEN_CLI_SUPPORT_ACTIONS: "1" };

const basics = [
	...["", "--version=1", "-e yen +version", "+", "+bogus", "+version +help"],
	...["+version", "--version", "--version +bogus", "+bogus --version"],
	...["+version --help", "+version extra", "+version -e foo"],
	...["+help", "--help", "-h", "+help --help", "+help --help=x", "+help -x"],
	...["+list-actions", "+list-actions --docs", "+list-actions --docs="],
	...["+list-actions --docs=maybe", "+list-actions --docs=false"],
	...["+list-actions --bogus", "+list-actions word", "+list-actions word -h"],
	...["+list-actions -h word", "+list-actions --docs=T"],
	...["+list-colors", "+list-colors --plain", "+list-colors --plain=2"],
	...["+boo", "+boo --help", "+show-config", "+crash-report"],
].map((line) => run(line));

const tiers = [
	run("+help", { env: support }),
	run("+help", { env: { YEN_CLI_INTERNAL_ACTIONS: "1" } }),
	run("+show-config --help", { env: { YEN_CLI_SUPPORT_ACTIONS: "YES" } }),
	run("+show-config --help", { env: { YEN_CLI_SUPPORT_ACTIONS: "tRue" } }),
	run("+show-config --help", { env: { YEN_CLI_SUPPORT_ACTIONS: "0" } }),
	run("+show-config --help", { env: { YEN_CLI_INTERNAL_ACTIONS: "1" } }),
	run("+crash-report --help", { env: support }),
	run("+boo --help", { env: { YEN_CLI_INTERNAL_ACTIONS: "1" } }),
];

export const ACTIONS = [
	...["version", "help", "list-fonts", "list-keybinds", "list-themes"],
	...["list-colors", "list-actions", "ssh", "ssh-cache", "edit-config"],
	...["show-config", "explain-config", "validate-config", "show-face"],
	...["crash-report", "boo", "new-window", "new-tab"],
	"toggle-quick-terminal",
];

const help = ACTIONS.filter(
	(name) => !["version", "help", "boo"].includes(name),
).flatMap((name) => ["--help", "-h"].map((flag) => run(`+${name} ${flag}`)));

export const CLI_CASES: CliCase[] = [...basics, ...tiers, ...help];
