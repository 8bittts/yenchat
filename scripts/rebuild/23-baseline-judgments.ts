// Reviewed judgments for the Ghostty feature-baseline comparison
// (`_docs/16-rebuild.md` → Ghostty feature baseline). `22-baseline-compare.ts`
// gives each gap the first judgment whose `ids` name it, or else the family
// judgment for its surface and gap. A gap with no judgment, or a judgment that
// matches no gap, fails the comparison, so a new upstream gap needs a review.
//
// `decision` records the operator's answer and starts `open`. `/update-yen`
// asks; write the answer here and run `22-baseline-compare.ts`:
// - `adopt`: the port is a `_docs/todos.md` item marked `Decision: adopt`.
//   When the port is in the app, capture YEN again (`20`) and remove the entry.
// - `opted-out`: `_docs/04-security.md` → Ghostty Feature Baseline has the
//   row, and `table` names its first cell; `tests/192` fails without it.
// An `open` or `adopt` row needs its backlog line, and `tests/192` fails while
// the two disagree.

export interface Judgment {
	ids?: string[];
	surface?: string;
	gap?: string;
	user_effect: string;
	recommendation: "adopt" | "opt-out" | "not-applicable";
	reasoning: string;
	/** The `Upstream feature` cell of the opt-out's row in the 04-security.md table. */
	table?: string;
	decision?: "open" | "adopt" | "opted-out" | "not-applicable";
}

const LAYOUT_IDS = [
	"GFB-default-keybind.super-alt-0.2ed0d1bf",
	"GFB-default-keybind.super-alt-1.324b715c",
	"GFB-default-keybind.super-alt-2.54a873a1",
	"GFB-default-keybind.super-alt-3.4cc43fa6",
	"GFB-default-keybind.super-alt-4.050bb4fc",
	"GFB-default-keybind.super-alt-5.d8ee474f",
	"GFB-default-keybind.super-alt-6.64d7718c",
	"GFB-default-keybind.super-alt-7.c0a4436e",
	"GFB-default-keybind.super-alt-8.97f51b18",
	"GFB-default-keybind.super-alt-9.1afab36c",
];

const PANE_LABEL_IDS = [
	"GFB-menu.Window-Resize-Split.2816e41b",
	"GFB-menu.Window-Resize-Split-Equalize-Splits.0e9c5980",
	"GFB-menu.Window-Resize-Split-Move-Divider-Down.95b5ab7c",
	"GFB-menu.Window-Resize-Split-Move-Divider-Left.2afdcd3e",
	"GFB-menu.Window-Resize-Split-Move-Divider-Right.0d79d5d2",
	"GFB-menu.Window-Resize-Split-Move-Divider-Up.fb0ddb0a",
	"GFB-menu.Window-Select-Next-Split.a954828b",
	"GFB-menu.Window-Select-Previous-Split.67b7e5d3",
	"GFB-menu.Window-Select-Split.80b23a05",
	"GFB-menu.Window-Select-Split-Select-Split-Above.401a8757",
	"GFB-menu.Window-Select-Split-Select-Split-Below.1ae238a9",
	"GFB-menu.Window-Select-Split-Select-Split-Left.646addb1",
	"GFB-menu.Window-Select-Split-Select-Split-Right.6a12caf2",
	"GFB-menu.Window-Zoom-Split.40d7b9fc",
	"GFB-menu.terminal-context-Close-Split.19d09d0f",
];

export const JUDGMENTS: Judgment[] = [
	// Already opted out in the Ghostty Feature Baseline table.
	{
		ids: ["GFB-cli.boo", "GFB-cli.crash-report", "GFB-cli.show-config"],
		user_effect:
			"The action is missing from `yen +help` and refuses to run unless a tier variable is set.",
		recommendation: "opt-out",
		reasoning:
			"The operator already opted out: the `+action` tiers hide support and internal actions (04-security.md table).",
		table: "`+show-config`, `+crash-report` and `+boo` as plain CLI actions",
		decision: "opted-out",
	},
	{
		ids: [
			"GFB-app-intent.intent-KeybindIntent.b4de09fb",
			"GFB-applescript.command-perform-action.6911a698",
		],
		user_effect:
			"Shortcuts and AppleScript can run only allowlisted actions, not any keybind action string.",
		recommendation: "opt-out",
		reasoning:
			"The operator already opted out: automation accepts only YEN's allowlist (04-security.md table).",
		table:
			"Every keybind action through AppleScript `perform action` and App Intents",
		decision: "opted-out",
	},
	// Config defaults.
	{
		ids: ["GFB-config.copy-on-select"],
		user_effect:
			"A selection also lands on the system clipboard, not only the selection clipboard.",
		recommendation: "opt-out",
		reasoning:
			"YEN chose `both` deliberately and Settings can write `false`; Ghostty's value stays one config line away. The 04-security.md table records the opt-out.",
		table: "`copy-on-select = primary` as the default",
		decision: "opted-out",
	},
	{
		ids: ["GFB-config.macos-titlebar-style"],
		user_effect:
			"Windows open with native titlebar tabs instead of Ghostty's transparent titlebar.",
		recommendation: "opt-out",
		reasoning:
			"YEN's horizontal titlebar tabs are a designed surface; Ghostty's style stays available by config. The 04-security.md table records the opt-out.",
		table: "`macos-titlebar-style = transparent` as the default",
		decision: "opted-out",
	},
	{
		ids: ["GFB-config.shell-integration-features"],
		user_effect:
			"The prompt keeps the cursor style chosen in Settings instead of turning it into a bar.",
		recommendation: "opt-out",
		reasoning:
			"A cursor chosen in Settings must show at the prompt; the engine's bar stays one config line away. The 04-security.md table records the opt-out.",
		table: "`cursor` in `shell-integration-features` as the default",
		decision: "opted-out",
	},
	{
		ids: ["GFB-config.term"],
		user_effect:
			"Shells see `TERM=xterm-yen`, so full-screen programs on a remote host without YEN's terminfo entry fail unless the SSH helper or a `term` line is in use.",
		recommendation: "opt-out",
		reasoning:
			"The ncurses database names its entry `ghostty` and macOS has none, so `xterm-ghostty` helps only hosts with Ghostty's own entry, and it costs a zmx rebuild and surviving sessions after a rollback. The 04-security.md table records the opt-out.",
		table: "`term = xterm-ghostty` as the default",
		decision: "opted-out",
	},
	{
		ids: ["GFB-config.window-save-state"],
		user_effect:
			"Windows and tabs always come back after a restart, even when macOS would not restore them.",
		recommendation: "opt-out",
		reasoning:
			"Persistent sessions depend on restored windows; Ghostty's `default` stays available by config. The 04-security.md table records the opt-out.",
		table: "`window-save-state = default` as the default",
		decision: "opted-out",
	},
	// Config values the app ignores.
	{
		ids: ["GFB-config-value.auto-update-channel-read-by-the-app.d3eddaaa"],
		user_effect:
			"`auto-update-channel = tip` has no effect; YEN always follows its one release feed.",
		recommendation: "opt-out",
		reasoning:
			"YEN publishes one signed stable feed and no tip channel to switch to. The 04-security.md table records the opt-out.",
		table: "`auto-update-channel`",
		decision: "opted-out",
	},
	{
		ids: [
			"GFB-config-value.macos-custom-icon-read-by-the-app.ee33e4cd",
			"GFB-config-value.macos-icon-frame-read-by-the-app.b832b710",
			"GFB-config-value.macos-icon-ghost-color-read-by-the-app.a676fad9",
			"GFB-config-value.macos-icon-read-by-the-app.97b1f36f",
			"GFB-config-value.macos-icon-screen-color-read-by-the-app.c24e073f",
		],
		user_effect:
			"The `macos-icon` keys have no effect; the app keeps its icon.",
		recommendation: "opt-out",
		reasoning:
			"YEN ships one icon and no code that draws another. The 04-security.md table records the opt-out.",
		table: "Custom app icon (`macos-icon` and its frame, colors and file keys)",
		decision: "opted-out",
	},
	// Default keybinds YEN changes or adds.
	{
		ids: ["GFB-default-keybind.alt-space.2f22c9f4"],
		user_effect:
			"While Dictation is on, Option + Space starts it instead of reaching the terminal program.",
		recommendation: "opt-out",
		reasoning:
			"Push-to-talk is a fixed YEN shortcut, Dictation is off by default, and Ghostty binds nothing there. The 04-security.md table records the opt-out.",
		table: "Option + Space unbound",
		decision: "opted-out",
	},
	{
		ids: ["GFB-default-keybind.ctrl-backquote.63df797f"],
		user_effect:
			"Control + Backtick toggles the Quick Terminal while YEN is active instead of reaching the terminal program.",
		recommendation: "opt-out",
		reasoning:
			"A default Quick Terminal shortcut is documented YEN behavior and Ghostty ships none to conflict with. The 04-security.md table records the opt-out.",
		table: "Control + Backtick unbound",
		decision: "opted-out",
	},
	{
		ids: ["GFB-default-keybind.shift-enter.0a5829b5"],
		user_effect:
			"Shift + Return sends a carriage return instead of Ghostty's encoded Shift + Return.",
		recommendation: "opt-out",
		reasoning:
			"Agent CLIs rely on it today; 04-security.md already watches for first-class upstream behavior.",
		table: "Encoded Shift + Return",
		decision: "opted-out",
	},
	{
		ids: LAYOUT_IDS,
		user_effect:
			"Command + Option + digit applies a YEN layout instead of reaching the terminal program.",
		recommendation: "opt-out",
		reasoning:
			"Ghostty binds nothing there, so YEN's layout shortcuts take no Ghostty default away. The 04-security.md table records the opt-out.",
		table: "Command + Option + digit unbound",
		decision: "opted-out",
	},
	{
		ids: [
			"GFB-default-keybind.super-alt-shift-j.76d224cf",
			"GFB-default-keybind.super-ctrl-shift-j.fa405b58",
			"GFB-default-keybind.super-shift-j.4d54f9d9",
			"GFB-default-keybind.super-alt-shift-u.6630feda",
			"GFB-default-keybind.super-ctrl-shift-u.13f54974",
			"GFB-default-keybind.super-shift-u.e819dfa7",
		],
		user_effect:
			"Write Screen File moves from Command + Shift + J to Command + Shift + U, and J opens the Scratchpad.",
		recommendation: "opt-out",
		reasoning:
			"The action keeps all three modes on a nearby key, and the Scratchpad needs a fixed key. The 04-security.md table records the opt-out.",
		table: "Write Screen File on Command + Shift + J",
		decision: "opted-out",
	},
	{
		ids: ["GFB-default-keybind.super-comma.1a9c80ab"],
		user_effect:
			"Command + Comma opens YEN Settings instead of opening the config file.",
		recommendation: "opt-out",
		reasoning:
			"Settings is the macOS convention for that key, and the menu still opens the config file. The 04-security.md table records the opt-out.",
		table: "Command + Comma opens the config file",
		decision: "opted-out",
	},
	{
		ids: [
			"GFB-default-keybind.super-shift-b.d7e892dd",
			"GFB-default-keybind.super-shift-o.0527d0d9",
		],
		user_effect:
			"Command + Shift + B and O run YEN features instead of reaching the terminal program.",
		recommendation: "opt-out",
		reasoning:
			"Ghostty binds neither key, so the fixed YEN shortcuts take no Ghostty default away. The 04-security.md table records the opt-out.",
		table: "Command + Shift + B and O unbound",
		decision: "opted-out",
	},
	// Palette rows for actions that macOS does not have.
	{
		ids: ["GFB-palette.show-on-screen-keyboard"],
		user_effect:
			"The palette has no Show On-Screen Keyboard row, which does nothing in Ghostty's Mac app.",
		recommendation: "not-applicable",
		reasoning:
			'The engine says of show_on_screen_keyboard: "Only implemented on Linux (GTK)."',
	},
	{
		ids: ["GFB-palette.open-config-new-window.545d81ee"],
		user_effect:
			"The palette has no Open Config in New Terminal Window row; Open Config does what that row does in Ghostty's Mac app.",
		recommendation: "not-applicable",
		reasoning:
			'The engine says of open_config:new_window: "GTK only." Ghostty\'s Mac app sends each open_config action to the OS default editor.',
	},
	// Menus.
	{
		ids: ["GFB-menu.app-Preferences.ceb6b95e"],
		user_effect:
			"Preferences becomes Open Configuration File, and Settings opens YEN's Settings window.",
		recommendation: "opt-out",
		reasoning:
			"Both paths stay one click away under clearer names. The 04-security.md table records the opt-out.",
		table: "Preferences… menu label",
		decision: "opted-out",
	},
	{
		ids: PANE_LABEL_IDS,
		user_effect:
			"The menu says Pane where Ghostty says Split; the items run the same actions.",
		recommendation: "opt-out",
		reasoning:
			"YEN calls a split a pane in every surface, and a label change takes no feature away. The 04-security.md table records the opt-out.",
		table: "Split in the menu labels",
		decision: "opted-out",
	},
	{
		ids: [
			"GFB-menu.View-Change-Tab-Title.7587491d",
			"GFB-menu.View-Quick-Terminal.5b0a606c",
			"GFB-menu.terminal-context-Change-Tab-Title.b37a7d87",
			"GFB-palette.Cancel-or-Skip-Update.038199bc",
		],
		user_effect:
			"The item reads Rename Tab, Quick Terminal with its key, or Cancel Update; it runs the same action.",
		recommendation: "opt-out",
		reasoning:
			"A label change takes no feature away. The 04-security.md table records the opt-out.",
		table: "Change Tab Title, Quick Terminal and Cancel or Skip Update labels",
		decision: "opted-out",
	},
	{
		ids: ["GFB-menu.Window-Use-as-Default.98f6ea58"],
		user_effect:
			"Use as Default is labeled Always Float on Top; it runs the same action.",
		recommendation: "opt-out",
		reasoning:
			"The YEN label says what the action does under Float on Top. The 04-security.md table records the opt-out.",
		table: "Use as Default menu label",
		decision: "opted-out",
	},
	{
		ids: ["GFB-menu.Window-Bring-All-to-Front.f6cb1b79"],
		user_effect:
			"Bring All to Front runs YEN's own handler instead of the AppKit default.",
		recommendation: "opt-out",
		reasoning:
			"The intent is the same; the signed-app check confirms it raises every terminal window. The 04-security.md table records the opt-out.",
		table: "AppKit's handler for Bring All to Front",
		decision: "opted-out",
	},
];
