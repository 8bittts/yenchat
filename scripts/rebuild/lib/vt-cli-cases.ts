import { SSH_CASES } from "./vt-cli-ssh-cases";

/** One run of the app's executable in a private home. `$HOME` stands for that home everywhere. */
export interface CliCase {
	args: string[];
	env?: Record<string, string>;
	/** Runs on a terminal of this many columns. The answer is then what the terminal gets. */
	columns?: number;
	/** The rows of that terminal, 60 without a value. */
	rows?: number;
	/** What a person types there, one step for each frame. */
	steps?: string[];
	/** Files below the home, written before the run. */
	files?: Record<string, string>;
	/** How many seconds ago a file below the home changed. */
	ages?: Record<string, number>;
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

const CONFIG = ".config/yen/config.yen";
const SUPPORT = "Library/Application Support/com.yenchat.yen";
const resources = { YEN_RESOURCES_DIR: "$HOME/res" };

/** One command line with this text as the user's configuration. */
const configured = (
	line: string,
	text: string,
	files: Record<string, string> = {},
) =>
	run(line, {
		env: { ...support, ...resources },
		files: { [CONFIG]: text, ...files },
	});

const EDITOR =
	'#!/bin/sh\nprintf "%s|" "$@" > "$HOME/edited"\nexit "$EDITOR_STATUS"\n';

const edit = [
	run("+edit-config", { read: [`${SUPPORT}/config.yen`, CONFIG] }),
	run("+edit-config --nope", { read: [`${SUPPORT}/config.yen`] }),
	configured("+edit-config", "title = a"),
	run("+edit-config", {
		files: { [`${SUPPORT}/config`]: "title = a", [CONFIG]: "title = b" },
	}),
	run("+edit-config", {
		env: { VISUAL: "$HOME/ed -w", EDITOR: "vi", EDITOR_STATUS: "7" },
		files: { ed: EDITOR },
		read: ["edited"],
	}),
	run("+edit-config", {
		env: {
			...{ VISUAL: "", EDITOR: "$HOME/ed", EDITOR_STATUS: "0" },
			XDG_CONFIG_HOME: "$HOME/a 'b' (c) $d",
		},
		files: { ed: EDITOR, "a 'b' (c) $d/yen/config.yen": "title = a" },
		read: ["edited", `${SUPPORT}/config.yen`],
	}),
];

const BROKEN = {
	"res/themes/red": "foreground = red\nbad = 1\nfont-size = x\n",
	".config/yen/b.yen": "font-size = y\nconfig-file = b.yen\n",
	"b.yen": "font-size = y\nconfig-file = c.yen\n",
};

const validate = [
	run("+validate-config", { read: [`${SUPPORT}/config.yen`, CONFIG] }),
	configured("+validate-config", "title = a"),
	configured(
		"+validate-config",
		[
			...["foreground = zz", "keybind = x", "bogus = 1", "font-size"],
			...["config-file = b.yen", "config-file = ?c.yen", "window-theme = zz"],
			...["config-file", "palette = 300=#111111", "keybind = a=nope"],
			"config-file = d.yen",
		].join("\n"),
		{
			".config/yen/d.yen":
				"font-size = x\nconfig-file = config.yen\nconfig-file = d.yen\n",
		},
	),
	configured("+validate-config", "config-file = sub", {
		".config/yen/sub/x": "",
	}),
	configured("+validate-config", "theme = light:red"),
	configured("+validate-config", "theme = "),
	configured("+validate-config", "theme = light:red,sepia:red"),
	configured("+validate-config", "theme = red", {
		"res/themes/red": "theme = light:x\nforeground = red\n",
	}),
	run("+validate-config --config-file=a.yen", {
		files: { "a.yen": "font-size = 9\nz = 1\n", [CONFIG]: "bogus = 1" },
	}),
	run("+validate-config --config-file=$HOME/a.yen", {
		files: { "a.yen": "font-size = 9\n" },
	}),
	run("+validate-config --config-file=a.yen", { files: { "a.yen": "" } }),
	run("+validate-config --config-file=", { files: { [CONFIG]: "bogus = 1" } }),
	...["=missing.yen", "", "=tmp"].map((value) =>
		run(`+validate-config --config-file${value}`),
	),
	run("+validate-config --nope"),
	...["missing", "a/b", "$HOME/none", "~/none", "red", "light:red,dark:gone"]
		.map((name) => `x = 1\ntheme = ${name}\nconfig-file = b.yen\n`)
		.flatMap((text) => [
			configured("+validate-config", text, BROKEN),
			run("+validate-config --config-file=$HOME/a.yen", {
				env: resources,
				files: { ...BROKEN, "a.yen": text },
			}),
		]),
];

const BINDINGS = [
	...["a=quit", "ctrl+shift+super+alt+up=new_split", "super+c=text:x y"],
	...["chain=text:\\x0d", "chain=copy_to_clipboard", "zero=goto_tab:+1_0"],
	...["ctrl+a>b=new_tab", "f5=increase_font_size:1.50", "ctrl+a>c=new_window"],
	...["ctrl+a>c>+=close_tab", "global:physical:kp_add=write_screen_file:copy"],
	...["catch_all=ignore", "alt+catch_all=resize_split:up,+10", "=+ctrl=quit"],
	...["one/a=goto_split:top", "one/b>c=jump_to_prompt:-1", "chain=quit"],
	...["two/x=open_config", "shift+Ä=csi:1;2", "chain=set_font_size:12"],
	"super+digit_1=goto_split:bottom",
]
	.map((line) => `keybind = ${line}`)
	.join("\n");

const REMOVED = [
	...["keybind = super+c=unbind", "keybind = super+n=unbind"],
	...["keybind = ctrl+a>b=quit", "keybind = ctrl+a>b=unbind"],
	...["keybind = super+t>x>y=quit", "keybind = super+d>x=unbind"],
	...["keybind = super+w>x>y=unbind", "keybind = super+z>q=quit"],
].join("\n");

const SETTINGS = [
	...["font-family = Menlo", "font-size = 19", "font-feature = -calt, liga"],
	...["font-feature = ss01=2", 'title = Ä "b"', "palette = 1=#010203"],
	...["key-remap = ctrl=super", "key-remap = right_alt=left_shift"],
	...["cursor-color = cell-foreground", "window-padding-x = 2,4"],
	...["quick-terminal-size = 50%,200px", "env = A=b", "theme = red"],
].join("\n");
const THEME = { "res/themes/red": "foreground = red\ncursor-text = blue\n" };

const NO_KEY =
	"keybind = clear\nkeybind = ctrl+=new_tab\nkeybind = ctrl++=quit\nkeybind = +=reset\nkeybind = a>shift+=ignore\n";

const show = [
	configured("+show-config", ""),
	run("+show-config", { env: support, read: [`${SUPPORT}/config.yen`] }),
	configured("+show-config", SETTINGS, THEME),
	configured(
		"+show-config --docs",
		"font-size = 19\nquick-terminal-size = 1px",
	),
	configured("+show-config --changes-only=false --no-pager", SETTINGS, THEME),
	configured("+show-config --default", SETTINGS, THEME),
	configured("+show-config --default --docs", SETTINGS, THEME),
	configured("+show-config --changes-only=0 --docs", "", THEME),
	configured("+show-config", BINDINGS),
	configured("+show-config", "keybind = clear"),
	configured("+show-config --what", ""),
	configured("+show-config", NO_KEY),
	configured("+show-config --docs", "link-url = false"),
	configured("+show-config --docs", "link ="),
];

const explain = [
	...["font-size", "copy_to_clipboard", "--option=copy_to_clipboard"],
	...[
		"--keybind=font-size",
		"--keybind=copy_to_clipboard",
		"nope",
		"--option=",
	],
	...["", "-x", "--bogus", "--no-pager", "--option=font-size --keybind=quit"],
	...["--no-pager theme -h", "font-family-bold", "unbind", "quit font-size"],
	...["quick-terminal-size", "scroll_page_down", "link"],
].map((line) => run(`+explain-config ${line}`));

const keybinds = [
	run("+list-keybinds", { read: [`${SUPPORT}/config.yen`] }),
	configured("+list-keybinds --default", BINDINGS),
	configured("+list-keybinds", BINDINGS),
	configured("+list-keybinds --docs --plain", BINDINGS),
	configured("+list-keybinds", REMOVED),
	configured("+list-keybinds", NO_KEY),
	configured("+list-keybinds", "keybind = clear"),
	configured("+list-keybinds", "keybind = clear\nkeybind = one/"),
	configured("+list-keybinds", `${BINDINGS}\nkeybind = `),
	configured("+list-keybinds --docs=x", ""),
];

const THEMES = {
	".config/yen/themes/Zed": "background = #ffffff\n",
	".config/yen/themes/apple": "foreground = red\n",
	".config/yen/themes/.DS_Store": "x",
	".config/yen/themes/folder/inner": "x",
	"res/themes/zed two": "background = 111111\n",
	"res/themes/Mid": "background = #fff\nbad = 1\n",
	"res/themes/_x": "background = zz\n",
};
const themed = (line: string, files: Record<string, string> = THEMES) =>
	run(line, { env: resources, files });

const themes = [
	...["", " --path", " --color=dark", " --color=light --plain", " --color=x"]
		.concat(" --color", " --color=", " --path=false --nope")
		.map((options) => themed(`+list-themes${options}`)),
	themed("+list-themes", {}),
	run("+list-themes", { files: { ".config/yen/themes/a": "title = a\n" } }),
	run("+list-themes"),
	themed("+list-themes", { "res/themes/a": "", "res/themes/b": "title = b" }),
];

/** Only families that are part of macOS: another name can open a download question, and a list would name the user's fonts. */
const fonts = [
	...["Menlo", "Helvetica Neue", "Apple Color Emoji"].flatMap((name) =>
		[[], ["--bold"], ["--italic", "--bold"], ["--style=light italic"]].map(
			(options) => ({ args: ["+list-fonts", `--family=${name}`, ...options] }),
		),
	),
	run("+list-fonts --nope"),
	run("+list-fonts --family"),
	run("+list-fonts --bold=x"),
];

/** A character that only the user's own fonts have would name them, so none is here. */
const faces = [
	...["", "--cp", "--cp=", "--cp=x", "--cp=-1", "--cp=0x200000", "--nope"],
	...["word", "--cp=65", "--cp=0x41", "--cp=0o101", "--cp=0b1000001"],
	...["--cp=6_5", "--cp=9", "--cp=0xd800", "--cp=0x2500 --style=bold"],
	...["--cp=0xe0b0", "--cp=0xf31b", "--cp=0x1f642"],
	...["--cp=0x2764 --presentation=emoji", "--cp=0x31 --presentation=emoji"],
	...["--cp=0x31 --presentation=text", "--cp=0x31 --presentation="],
	...["--cp=65 --presentation=x", "--cp=65 --presentation", "--cp=65 --style"],
	...["bold", "italic", "bold_italic", "regular", "", "x"].map(
		(style) => `--cp=65 --style=${style}`,
	),
	...["--string=A\u2500\u{1f642}\uf31b", "--string=ab --cp=99", "--string="],
	...["--string", "--cp=65 --font-family=Menlo", "--cp=65 --nope=1"],
	...["--cp=65 --font-size=x", "--cp=65 word", "--cp=65 -h"],
	...["--cp=65 -e", "--cp=65 -e --style=bold", "--config-file=a --cp=65"],
].map((options) => run(`+show-face ${options}`.trim()));

const chosen = [
	["font-family = Menlo", "--cp=65"],
	["font-family = Menlo", "--cp=65 --style=bold_italic"],
	["font-family = Menlo", "--cp=0xe0b0"],
	["font-family = Menlo\nfont-family = Apple Color Emoji", "--cp=0x1f642"],
	["font-family = Menlo\nfont-family = Helvetica Neue", "--string=A\u0416"],
	["font-family-bold = Helvetica Neue", "--cp=65"],
	["font-family-bold = Helvetica Neue", "--cp=65 --style=bold"],
	["font-family-bold = Helvetica Neue", "--cp=65 --style=bold_italic"],
	[
		"font-family = Menlo\nfont-family-bold = Helvetica Neue\nfont-style-bold = false",
		"--cp=65 --style=bold",
	],
	["font-family = Helvetica Neue\nfont-style = light", "--cp=65"],
	[
		"font-codepoint-map = U+0041-U+0042,U+2500=Helvetica Neue",
		"--string=ABC\u2500",
	],
	["font-codepoint-map = U+0041=Helvetica Neue", "--cp=65 --style=italic"],
	["bogus = 1\nfont-size = x", "--cp=65"],
].map(([text = "", options]) => configured(`+show-face ${options}`, text));

const windows = ["+new-window", "+new-tab"].flatMap((action) =>
	[
		...["", "--title=a", "--class=x", "--class= -h", "-e top --help", "word"],
		...["--title=a -h", "--working-directory=home", "--working-directory=no"],
		...["--working-directory=~/tmp", "--working-directory=tmp", "--class"],
		...["--surface-id=0x1_f", "--surface-id=x", "--surface-id=-1"],
		...["--surface-id=99999999999999999999", "--surface-id=", "--surface-id"],
		"--working-directory=",
	].map((options) => run(`${action} ${options}`.trim())),
);
const quick = [
	"",
	" --class=x",
	" --class",
	" --nope",
	" word",
	" --class=",
].map((options) => run(`+toggle-quick-terminal${options}`));

const chords = [
	"clear",
	...["ctrl+a>b=new_tab", "ctrl+a>shift+c=close_tab", "ctrl+a>é>x=quit"],
	...["cmd+alt+shift+ctrl+f1=new_split:left", "cmd+k=text:hi, \x1b[41mé:x"],
	...["chain=increase_font_size:2", "ctrl+world=ignore", "catch_all=ignore"],
	...["ctrl+digit_1=goto_tab:1", "ctrl+1=goto_tab:2", "shift+z=quit"],
	...["alt+z=quit", "ctrl+z=quit", "ctrl+あ=reload_config", "b=new_window"],
	...["work/ctrl+q>catch_all=deactivate_key_table", "work/x=quit"],
	...["arrows/up=scroll_page_up", "a_long_table_name/cmd+down=reset"],
]
	.map((bind) => `keybind = ${bind}\n`)
	.join("");
const terminals: CliCase[] = [
	...[120, 72, 40].map((columns) => run("+list-colors", { columns })),
	run("+list-colors --plain", { columns: 40 }),
	run("+list-keybinds --default", { columns: 120 }),
	run("+list-keybinds --default --docs", { columns: 100 }),
	run("+list-keybinds", { columns: 160, files: { [CONFIG]: chords } }),
	run("+list-keybinds", {
		columns: 80,
		files: { [CONFIG]: "keybind = clear\n" },
	}),
	run("+list-keybinds", { columns: 80, files: { [CONFIG]: NO_KEY } }),
];

const CRASHES = ".local/state/yen/crash";
const crashes = [
	...["", " --nope", " word"].map((options) =>
		run(`+crash-report${options}`, {
			env: support,
			files: {
				[`${CRASHES}/b.yencrash`]: "x",
				[`${CRASHES}/a.yencrash`]: "x",
				[`${CRASHES}/minute`]: "x",
				[`${CRASHES}/later`]: "x",
				[`${CRASHES}/folder/inner`]: "x",
			},
			ages: {
				[`${CRASHES}/b.yencrash`]: 40_000_030,
				[`${CRASHES}/a.yencrash`]: 700_030,
				[`${CRASHES}/minute`]: 90,
				[`${CRASHES}/later`]: -9000,
			},
		}),
	),
	run("+crash-report", { env: support }),
	run("+crash-report", { env: support, files: { [CRASHES]: "a file" } }),
];

export const CLI_CASES: CliCase[] = [
	...[...basics, ...tiers, ...help],
	...[...edit, ...validate, ...show, ...explain, ...keybinds],
	...[...themes, ...fonts, ...faces, ...chosen, ...windows, ...quick],
	...[...SSH_CASES, ...crashes],
	...terminals,
];
