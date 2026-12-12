// Which signed-app matrix rows the committed runtime captures answer
// (rebuild/captures/candidate-runtime.json and candidate-runtime-sessions-on.json
// from 04-capture-runtime.ts --app).
// Each judge returns human-readable failures; an empty list means the row passes.

export interface RuntimeCapture {
	copy: { bundle_identifier: string };
	cleanup: {
		descendants_left: number;
		yenverify_left: number;
		preferences_restored: boolean;
	};
	fixture: { entry_shell?: string; persistent_sessions: string };
	launch: { probe_completed: boolean };
	operator_state: { changed_paths: number };
	process: { descendants?: string[] };
	shell: {
		credential_names_seen?: number;
		environment_names: string[];
		harness_canary_seen?: boolean;
		identity?: Record<string, string | null>;
		interactive: boolean;
		login: boolean;
		replies?: Record<string, string>;
		yen_precmd_loaded: boolean;
		yen_preexec_loaded?: boolean;
		yen_chpwd_loaded?: boolean;
		yen_deferred_init_gone?: boolean;
		yen_bin_dir_seen?: boolean;
		yen_cli_exit?: number | null;
		yen_cli_version?: string | null;
		yen_web_status_exit?: number | null;
		yen_web_status?: {
			window?: string | null;
			split?: string | null;
			focused?: string | null;
			acknowledged_executable?: string | null;
		} | null;
		yen_reload_other_exit?: number | null;
		yen_reload_other_not_running?: boolean;
		yen_sudo_function_loaded?: boolean;
		yen_sudo_stub_argv?: string[];
		yen_welcome_nested?: string | null;
		yen_y_function_loaded?: boolean;
		yen_browse_function_loaded?: boolean;
		yen_y_cd_pwd?: string | null;
		yen_web_open_exit?: number | null;
		yen_web_open_split_exit?: number | null;
		yen_web_status_after_split?: {
			window?: string | null;
			split?: string | null;
			focused?: string | null;
			acknowledged_executable?: string | null;
		} | null;
		yen_web_status_after_split_exit?: number | null;
		yen_web_reload_split_closed_exit?: number | null;
		yen_web_reload_split_closed_rejects?: boolean;
		yen_web_reload_split_open_exit?: number | null;
		yen_web_back_split_closed_exit?: number | null;
		yen_web_back_split_closed_rejects?: boolean;
		yen_web_back_split_open_exit?: number | null;
		yen_web_back_split_open_no_history?: boolean;
		yen_web_forward_split_open_exit?: number | null;
		yen_web_forward_split_open_no_history?: boolean;
		yen_web_close_split_exit?: number | null;
		yen_web_close_split_ok?: boolean;
		yen_web_back_automatic_exit?: number | null;
		yen_web_back_automatic_no_history?: boolean;
		yen_web_close_automatic_exit?: number | null;
		yen_web_close_automatic_window_ok?: boolean;
		yen_web_back_window_closed_exit?: number | null;
		yen_web_back_window_closed_rejects?: boolean;
		yen_pane_cwd_exit?: number | null;
		yen_osc133_has_a?: boolean;
		yen_osc133_has_c?: boolean;
		yen_osc133_has_d0?: boolean;
		yen_osc133_has_d1?: boolean;
		yen_osc7_spaced_unescaped?: boolean;
		yen_cd_spaced_pwd?: string | null;
		yen_terminal_link_harness_recorded?: boolean;
		yen_terminal_link_defaults_off?: boolean;
		yen_terminal_link_off_window_closed?: boolean;
		yen_terminal_link_off_split_closed?: boolean;
		yen_terminal_link_capture_window_open?: boolean;
		yen_terminal_link_capture_split_closed?: boolean;
		yen_terminal_link_split_both_open?: boolean;
		yen_terminal_link_mailto_window_closed?: boolean;
		yen_terminal_link_mailto_split_closed?: boolean;
		yen_which?: string | null;
		path_yen_bin_dir_entries?: number;
		zmx_dir_mode?: string | null;
		surface_id_matches_zmx_session?: boolean;
		yen_variables?: Record<string, string>;
		bash_version?: string | null;
		bash_rcfile_marker?: string | null;
		histfile_exported?: boolean;
		yen_bash_integration_loaded?: boolean;
	};
}

const VERIFY = "com.yenchat.yenverify";
const CAPTURE_OFF = "rebuild/captures/candidate-runtime.json";
const CAPTURE_ON = "rebuild/captures/candidate-runtime-sessions-on.json";
const CAPTURE_BASH = "rebuild/captures/candidate-runtime-bash.json";
const YEN_BASH_INJECT_VARS = [
	"YEN_BASH_INJECT",
	"YEN_BASH_ENV",
	"YEN_BASH_RCFILE",
	"YEN_BASH_UNEXPORT_HISTFILE",
] as const;
const MARKER_VARS = [
	"YEN_PERSISTENT_SESSION",
	"YEN_PERSISTENT_SESSION_ZMX",
	"YEN_REMOTE_PANE",
] as const;

function descendants(r: RuntimeCapture): string[] {
	return r.process.descendants ?? [];
}

function treeNames(tree: string[], needle: string): boolean {
	return tree.some(
		(name) =>
			name === needle || name.includes(needle) || name.includes(`(${needle})`),
	);
}

function captureHygiene(r: RuntimeCapture): string[] {
	const out: string[] = [];
	if (r.copy.bundle_identifier !== VERIFY)
		out.push(`bundle_identifier is ${r.copy.bundle_identifier}, not ${VERIFY}`);
	if (r.launch.probe_completed !== true) out.push("the probe did not complete");
	if (r.cleanup.descendants_left !== 0)
		out.push(`descendants_left is ${r.cleanup.descendants_left}`);
	if (r.cleanup.yenverify_left !== 0)
		out.push(`yenverify_left is ${r.cleanup.yenverify_left}`);
	if (r.cleanup.preferences_restored !== true)
		out.push("preferences were not restored");
	if (r.operator_state.changed_paths !== 0)
		out.push(
			`operator state changed (${r.operator_state.changed_paths} paths)`,
		);
	return out;
}

function captureOkOff(r: RuntimeCapture): string[] {
	const out = captureHygiene(r);
	if (!String(r.fixture.persistent_sessions).includes("off"))
		out.push("persistent sessions were not off");
	return out;
}

function captureOkBash(r: RuntimeCapture): string[] {
	const out = captureOkOff(r);
	if (!String(r.fixture.entry_shell ?? "").includes("bash"))
		out.push("fixture entry_shell is not bash");
	return out;
}

function yenBashInjectVarsAbsent(r: RuntimeCapture): string[] {
	const names = new Set(r.shell.environment_names);
	return YEN_BASH_INJECT_VARS.filter((name) => names.has(name)).map(
		(name) => `${name} is still in the shell environment`,
	);
}

function captureOkOn(r: RuntimeCapture): string[] {
	const out = captureHygiene(r);
	if (!String(r.fixture.persistent_sessions).includes("on"))
		out.push("persistent sessions were not on");
	const tree = descendants(r);
	if (!treeNames(tree, "zmx")) out.push("process tree has no zmx");
	return out;
}

function markerVarsAbsent(r: RuntimeCapture): string[] {
	const out: string[] = [];
	const names = new Set(r.shell.environment_names);
	for (const name of MARKER_VARS) {
		if (names.has(name)) out.push(`${name} is in the shell environment`);
	}
	return out;
}

function shellFeatures(r: RuntimeCapture): string {
	return r.shell.yen_variables?.YEN_SHELL_FEATURES ?? "";
}

const ALLOWED_YEN_VARIABLES = [
	"YEN_BIN_DIR",
	"YEN_IDE_LAST_STATUS",
	"YEN_RESOURCES_DIR",
	"YEN_SHELL_FEATURES",
	"YEN_SURFACE_ID",
	"YEN_VERSION",
	"YEN_WELCOME_SHOWN",
] as const;

function yenVariableKeySet(r: RuntimeCapture): string[] {
	return Object.keys(r.shell.yen_variables ?? {}).sort();
}

function judgeAllowedYenVariables(r: RuntimeCapture): string[] {
	const keys = yenVariableKeySet(r);
	const allowed = [...ALLOWED_YEN_VARIABLES];
	if (keys.length !== allowed.length || keys.some((k, i) => k !== allowed[i])) {
		return [
			`YEN_* variables are ${keys.join(", ")}, not ${allowed.join(", ")}`,
		];
	}
	return [];
}

/** Reference-runtime replies; candidate must stay aligned until re-captured. */
const REFERENCE_REPLY_DA1 = "\\x1b[?62;22;52c";
const REFERENCE_REPLY_DA2 = "\\x1b[>1;10;0c";
const REFERENCE_REPLY_XTVERSION = "\\x1bP>|yen 1.0.313\\x1b\\";
const DEFAULT_SHELL_FEATURES = "cursor:blink,path,title,sudo";
const VERIFY_COPY = "<verify-copy>";
const FIXTURE_HOME = "<fixture-home>";
const Y_CD_TARGET = `${FIXTURE_HOME}/out/tree/a/b`;

function fixtureHomePath(
	value: string | undefined,
	expected: string,
): string[] {
	if (value !== expected) {
		return [`path is ${String(value)}, not ${expected}`];
	}
	return [];
}

function verifyCopyPath(value: string | undefined, suffix: string): string[] {
	if (!value?.startsWith(VERIFY_COPY) || !value.endsWith(suffix)) {
		return [`path is ${String(value)}, not ${VERIFY_COPY}...${suffix}`];
	}
	return [];
}

function marketingVersion(value: string | undefined): string[] {
	if (!value || !/^\d+\.\d+$/.test(value)) {
		return [`version is ${String(value)}, not a marketing x.y form`];
	}
	return [];
}

function judgeHookOsc133(shell: RuntimeCapture["shell"]): string[] {
	const out: string[] = [];
	if (shell.yen_osc133_has_c !== true)
		out.push("OSC 133 C was not recorded for a command");
	if (shell.yen_osc133_has_d0 !== true)
		out.push("OSC 133 D;0 was not recorded after true");
	if (shell.yen_osc133_has_d1 !== true)
		out.push("OSC 133 D;1 was not recorded after false");
	return out;
}

function judgeHookReportPwd(shell: RuntimeCapture["shell"]): string[] {
	const out: string[] = [];
	if (shell.yen_osc7_spaced_unescaped !== true)
		out.push("kitty-shell-cwd OSC 7 did not include the spaced path");
	return [
		...out,
		...fixtureHomePath(
			shell.yen_cd_spaced_pwd ?? undefined,
			`${FIXTURE_HOME}/out/tree/a b`,
		),
	];
}

function judgeWebStatefulTargets(shell: RuntimeCapture["shell"]): string[] {
	const out: string[] = [];
	const rejectExit = (
		exit: number | null | undefined,
		ok: boolean | undefined,
		label: string,
	) => {
		if (exit === 0) out.push(`${label} succeeded before a split existed`);
		if (ok !== true) out.push(`${label} did not report no split is open`);
	};
	const noHistoryExit = (
		exit: number | null | undefined,
		ok: boolean | undefined,
		label: string,
	) => {
		if (exit !== 2) out.push(`${label} exited ${String(exit)}, not 2`);
		if (ok !== true) out.push(`${label} did not report empty history`);
	};
	const successExit = (
		exit: number | null | undefined,
		ok: boolean | undefined,
		label: string,
		okMessage: string,
	) => {
		if (exit !== 0) out.push(`${label} exited ${String(exit)}, not 0`);
		if (ok !== true) out.push(`${label} did not report ${okMessage}`);
	};

	rejectExit(
		shell.yen_web_reload_split_closed_exit,
		shell.yen_web_reload_split_closed_rejects,
		"reload --target split",
	);
	if (shell.yen_web_reload_split_open_exit !== 0)
		out.push(
			`reload --target split after open exited ${String(shell.yen_web_reload_split_open_exit)}, not 0`,
		);
	rejectExit(
		shell.yen_web_back_split_closed_exit,
		shell.yen_web_back_split_closed_rejects,
		"back --target split",
	);
	noHistoryExit(
		shell.yen_web_back_split_open_exit,
		shell.yen_web_back_split_open_no_history,
		"back --target split after open",
	);
	noHistoryExit(
		shell.yen_web_forward_split_open_exit,
		shell.yen_web_forward_split_open_no_history,
		"forward --target split after open",
	);
	successExit(
		shell.yen_web_close_split_exit,
		shell.yen_web_close_split_ok,
		"close --target split",
		"Browser split closed.",
	);
	noHistoryExit(
		shell.yen_web_back_automatic_exit,
		shell.yen_web_back_automatic_no_history,
		"back --automatic after closing the split",
	);
	successExit(
		shell.yen_web_close_automatic_exit,
		shell.yen_web_close_automatic_window_ok,
		"close --automatic after the split closed",
		"Browser window closed.",
	);
	if (shell.yen_web_back_window_closed_exit !== 2)
		out.push(
			`back --target window after close exited ${String(shell.yen_web_back_window_closed_exit)}, not 2`,
		);
	if (shell.yen_web_back_window_closed_rejects !== true)
		out.push("back --target window did not report no window is open");
	return out;
}

function judgeSudoStubArgv(argv: string[]): string[] {
	const out: string[] = [];
	if (argv.length !== 3)
		out.push(`sudo stub recorded ${String(argv.length)} lines, not 3`);
	const ls = argv[0] ?? "";
	if (!ls.includes("--preserve-env=TERMINFO") || !ls.endsWith(" ls"))
		out.push(
			`sudo ls argv is ${ls || "(missing)"}, not --preserve-env=TERMINFO ls`,
		);
	const edit = argv[1] ?? "";
	if (edit.includes("preserve-env") || edit !== "-e f")
		out.push(`sudo -e argv is ${edit || "(missing)"}, not -e f`);
	const editLong = argv[2] ?? "";
	if (editLong.includes("preserve-env") || editLong !== "--edit g")
		out.push(`sudo --edit argv is ${editLong || "(missing)"}, not --edit g`);
	return out;
}

export const RUNTIME_CAPTURE_APPLY_SLICE_NOTES: Record<string, string> = {
	"ESS-surface-id-is-uuid":
		"The committed verify capture proves YEN_SURFACE_ID matches ZMX_SESSION on first attach only; relaunch and the split header still need the disposable-user fixture.",
	"ECA-feature-cursor":
		"The capture only proves the cursor feature is enabled in YEN_SHELL_FEATURES; vi-mode CSI sequences and the Settings bar still need a visual fixture.",
	"ECA-feature-title":
		"The capture only proves the title feature is enabled; abbreviated path and command titles still need a deep-directory fixture.",
	"ECA-hook-osc133":
		"The capture proves OSC 133 C and D;0/D;1 from true and false through yen hooks; OSC 133 B in prompts and jump-to-prompt still need raw pane output.",
	"ECA-hook-report-pwd":
		"The capture proves kitty-shell-cwd OSC 7 after cd into a spaced path; split header and new-split directory still need UI fixtures.",
	"ECA-reload":
		"The capture only proves TERM_PROGRAM=other yen reload exits 1 without signaling; config edit, in-app yen reload, and the reload toast still need a font-size fixture.",
	"ECA-web-status":
		"The capture only proves yen web status with only the window open; split-open and focused-target fixtures still need their own pane setup.",
	"ECA-feature-sudo":
		"The capture only proves the sudo wrapper argv for ls, sudoedit, and --edit against a stub; without TERMINFO and a live sudo invocation still need separate fixtures.",
	"ECA-welcome-once":
		"The capture only proves YEN_WELCOME_SHOWN survives a nested login shell; the banner on a new tab and the no-banner nested tree still need UI fixtures.",
	"ECA-y-cd-on-quit":
		"The capture only proves y cd-after-quit with a stub browse launcher; yazi navigation, browse without cd, and y outside YEN still need their fixtures.",
	"ECA-web-open":
		"The capture only proves yen web open exits 0 with the default guide; loopback URLs, focus-without-reset, and split open still need dedicated fixtures.",
	"ECA-web-open-split":
		"The capture only proves yen web open --split exits 0 and status reports split=open; split history, no-window fail-closed, and --target split still need dedicated fixtures.",
	"ECA-web-stateful-targets":
		"The capture proves reload, back, forward, close, automatic, split, and window targets against empty history and closed surfaces; focused target routing and real navigation history on two fixture pages still need fixtures.",
	"ECA-pane-report-applied":
		"The capture only proves yen pane cwd accepts a directory path; split header, sidebar label, and OSC 7 restore after sleep still need a worktree fixture.",
	"ECA-shell-entry-bash":
		"The capture uses command = direct:/bin/bash --rcfile on a shared Mac because login resets HOME; the fixture rcfile sources yen.bash then records the probe. A second custom rcfile path still needs its own fixture.",
	"ECA-terminal-links":
		"The capture prints one link kind on the top four rows from column 0, cmd-clicks a fixed point inside those cells with the dictionary's send mouse position and send mouse button on terminal 1, and checks yen web status for four preference combinations after relaunching when prefs change; default-browser routing with capture off, OSC 8-only links, and encodeKey hang under activation are not exercised.",
};

export const RUNTIME_CAPTURE_JUDGES: Record<
	string,
	(r: RuntimeCapture) => string[]
> = {
	"ESS-default-off-in-other-identities": (r) => {
		const out = captureOkOff(r);
		const tree = descendants(r);
		if (!treeNames(tree, "login")) out.push("process tree has no login");
		if (!treeNames(tree, "zsh")) out.push("process tree has no zsh");
		if (treeNames(tree, "zmx")) out.push("process tree lists zmx");
		return out;
	},
	"ESS-marker-never-reaches-shell": (r) => {
		const out = [...captureOkOn(r), ...markerVarsAbsent(r)];
		if (r.shell.environment_names.includes("ZMX_DIR_MODE")) {
			if (r.shell.zmx_dir_mode !== "0700")
				out.push(`ZMX_DIR_MODE is ${String(r.shell.zmx_dir_mode)}, not 0700`);
		}
		return out;
	},
	"ECA-shell-entry-bash": (r) => {
		const out = captureOkBash(r);
		if (r.shell.bash_rcfile_marker !== "1")
			out.push(
				`bash rcfile marker is ${String(r.shell.bash_rcfile_marker)}, not 1`,
			);
		out.push(...yenBashInjectVarsAbsent(r));
		if (r.shell.histfile_exported !== false)
			out.push(
				`HISTFILE export state changed (histfile_exported is ${String(r.shell.histfile_exported)})`,
			);
		if (r.shell.yen_bash_integration_loaded !== true)
			out.push("bash shell integration did not load");
		if (r.shell.interactive !== true) out.push("shell is not interactive");
		const tree = descendants(r);
		if (!treeNames(tree, "login")) out.push("process tree has no login");
		if (!treeNames(tree, "bash") && !treeNames(tree, "sleep"))
			out.push("process tree has no bash");
		if (treeNames(tree, "zmx")) out.push("process tree lists zmx");
		return out;
	},
	"ECA-shell-entry-zsh": (r) => {
		const out = captureOkOff(r);
		if (r.shell.login !== true) out.push("shell is not login");
		if (r.shell.interactive !== true) out.push("shell is not interactive");
		if (r.shell.yen_precmd_loaded !== true)
			out.push("yen precmd integration did not load");
		const names = new Set(r.shell.environment_names);
		if (names.has("YEN_ZSH_ZDOTDIR"))
			out.push("YEN_ZSH_ZDOTDIR is still in the shell environment");
		if (!names.has("ZDOTDIR"))
			out.push("ZDOTDIR is missing from the environment");
		if (r.shell.yen_deferred_init_gone !== true)
			out.push("_yen_deferred_init is still defined after the first precmd");
		return out;
	},
	"ECA-feature-cursor": (r) => {
		const out = captureOkOff(r);
		if (!shellFeatures(r).includes("cursor"))
			out.push("YEN_SHELL_FEATURES does not include cursor");
		if (r.shell.yen_preexec_loaded !== true)
			out.push("yen preexec integration did not load");
		return out;
	},
	"ECA-feature-title": (r) => {
		const out = captureOkOff(r);
		if (!shellFeatures(r).includes("title"))
			out.push("YEN_SHELL_FEATURES does not include title");
		if (r.shell.yen_preexec_loaded !== true)
			out.push("yen preexec integration did not load");
		return out;
	},
	"ECA-hook-osc133": (r) => [
		...captureOkOff(r),
		...(r.shell.yen_precmd_loaded !== true
			? ["yen precmd integration did not load"]
			: []),
		...(r.shell.yen_preexec_loaded !== true
			? ["yen preexec integration did not load"]
			: []),
		...judgeHookOsc133(r.shell),
	],
	"ECA-hook-report-pwd": (r) => [
		...captureOkOff(r),
		...(r.shell.yen_chpwd_loaded !== true
			? ["_yen_report_pwd is not installed"]
			: []),
		...judgeHookReportPwd(r.shell),
	],
	"ECA-web-status": (r) => {
		const out = captureOkOff(r);
		if (r.shell.yen_web_status_exit !== 0)
			out.push(
				`$YEN_BIN_DIR/yen web status exited ${String(r.shell.yen_web_status_exit)}`,
			);
		const status = r.shell.yen_web_status;
		if (status?.window !== "open")
			out.push(`web status window is ${String(status?.window)}, not open`);
		if (status?.split !== "closed")
			out.push(`web status split is ${String(status?.split)}, not closed`);
		const focused = status?.focused;
		if (
			focused !== "window" &&
			focused !== "none" &&
			focused !== null &&
			focused !== undefined
		)
			out.push(`web status focused is ${String(focused)}, not window or none`);
		out.push(
			...verifyCopyPath(
				status?.acknowledged_executable ?? undefined,
				"/Contents/MacOS/yen",
			),
		);
		return out;
	},
	"ECA-reload": (r) => {
		const out = captureOkOff(r);
		if (r.shell.yen_reload_other_exit !== 1)
			out.push(
				`TERM_PROGRAM=other yen reload exited ${String(r.shell.yen_reload_other_exit)}, not 1`,
			);
		if (r.shell.yen_reload_other_not_running !== true)
			out.push(
				"TERM_PROGRAM=other yen reload did not print YEN Terminal is not running",
			);
		return out;
	},
	"ECA-feature-sudo": (r) => {
		const out = captureOkOff(r);
		if (!shellFeatures(r).includes("sudo"))
			out.push("YEN_SHELL_FEATURES does not include sudo");
		if (r.shell.yen_sudo_function_loaded !== true)
			out.push("the sudo shell function is not defined");
		return [...out, ...judgeSudoStubArgv(r.shell.yen_sudo_stub_argv ?? [])];
	},
	"ECA-welcome-once": (r) => {
		const out = captureOkOff(r);
		if (r.shell.yen_variables?.YEN_WELCOME_SHOWN !== "1")
			out.push(
				`YEN_WELCOME_SHOWN is ${String(r.shell.yen_variables?.YEN_WELCOME_SHOWN)}, not 1`,
			);
		if (r.shell.yen_welcome_nested !== "1")
			out.push(
				`nested zsh YEN_WELCOME_SHOWN is ${String(r.shell.yen_welcome_nested)}, not 1`,
			);
		return out;
	},
	"ECA-y-cd-on-quit": (r) => {
		const out = captureOkOff(r);
		if (r.shell.yen_y_function_loaded !== true)
			out.push("the y shell function is not defined");
		if (r.shell.yen_browse_function_loaded !== true)
			out.push("the browse shell function is not defined");
		out.push(
			...fixtureHomePath(r.shell.yen_y_cd_pwd ?? undefined, Y_CD_TARGET),
		);
		return out;
	},
	"ECA-web-open": (r) => {
		const out = captureOkOff(r);
		if (r.shell.yen_web_open_exit !== 0)
			out.push(
				`$YEN_BIN_DIR/yen web open exited ${String(r.shell.yen_web_open_exit)}`,
			);
		return out;
	},
	"ECA-web-open-split": (r) => {
		const out = captureOkOff(r);
		if (r.shell.yen_web_open_split_exit !== 0)
			out.push(
				`$YEN_BIN_DIR/yen web open --split exited ${String(r.shell.yen_web_open_split_exit)}`,
			);
		if (r.shell.yen_web_status_after_split_exit !== 0)
			out.push(
				`web status after --split exited ${String(r.shell.yen_web_status_after_split_exit)}`,
			);
		const status = r.shell.yen_web_status_after_split;
		if (status?.split !== "open")
			out.push(`split is ${String(status?.split)} after --split, not open`);
		if (status?.window !== "open")
			out.push(`window is ${String(status?.window)} after --split, not open`);
		return out;
	},
	"ECA-web-stateful-targets": (r) => [
		...captureOkOff(r),
		...judgeWebStatefulTargets(r.shell),
	],
	"ECA-terminal-links": (r) => {
		const out = captureOkOff(r);
		if (r.shell.yen_terminal_link_harness_recorded !== true)
			out.push("the terminal link harness did not record results");
		if (r.shell.yen_terminal_link_defaults_off !== true)
			out.push(
				"Open Links in YEN and Open the Browser in a Split were not both off by default",
			);
		if (r.shell.yen_terminal_link_off_window_closed !== true)
			out.push(
				"with capture off, cmd-click on https left the browser window open",
			);
		if (r.shell.yen_terminal_link_off_split_closed !== true)
			out.push("with capture off, cmd-click on https opened a browser split");
		if (r.shell.yen_terminal_link_capture_window_open !== true)
			out.push(
				"with capture on, cmd-click on https did not open the browser window",
			);
		if (r.shell.yen_terminal_link_capture_split_closed !== true)
			out.push("with capture on and split off, cmd-click opened a split");
		if (r.shell.yen_terminal_link_split_both_open !== true)
			out.push(
				"with capture and split on, cmd-click did not open a split with the utility window closed",
			);
		if (r.shell.yen_terminal_link_mailto_window_closed !== true)
			out.push("cmd-click on mailto opened the YEN browser window");
		if (r.shell.yen_terminal_link_mailto_split_closed !== true)
			out.push("cmd-click on mailto opened a browser split");
		return out;
	},
	"ECA-pane-report-applied": (r) => {
		const out = captureOkOff(r);
		if (r.shell.yen_pane_cwd_exit !== 0)
			out.push(
				`$YEN_BIN_DIR/yen pane cwd exited ${String(r.shell.yen_pane_cwd_exit)}, not 0`,
			);
		return out;
	},
	"ECA-feature-path": (r) => {
		const out = captureOkOff(r);
		if (!shellFeatures(r).includes("path"))
			out.push("YEN_SHELL_FEATURES does not include path");
		if (r.shell.path_yen_bin_dir_entries !== 1)
			out.push(
				`PATH lists YEN_BIN_DIR ${String(r.shell.path_yen_bin_dir_entries)} times, not once`,
			);
		const binDir = r.shell.yen_variables?.YEN_BIN_DIR;
		const which = r.shell.yen_which;
		if (!binDir || !which?.startsWith(`${binDir}/`))
			out.push("command -v yen does not resolve under YEN_BIN_DIR");
		if (r.shell.yen_cli_exit !== 0)
			out.push(
				`$YEN_BIN_DIR/yen version exited ${String(r.shell.yen_cli_exit)}`,
			);
		return out;
	},
	"ESS-login-shell-under-zmx": (r) => {
		const out = captureOkOn(r);
		if (r.shell.login !== true) out.push("shell is not login");
		if (r.shell.interactive !== true) out.push("shell is not interactive");
		if (r.shell.yen_precmd_loaded !== true)
			out.push("yen precmd integration did not load");
		return out;
	},
	"ESS-surface-id-is-uuid": (r) => {
		const out = captureOkOn(r);
		if (r.shell.surface_id_matches_zmx_session !== true)
			out.push("YEN_SURFACE_ID does not match ZMX_SESSION");
		const surfaceId = r.shell.yen_variables?.YEN_SURFACE_ID;
		if (surfaceId !== "<uuid>")
			out.push(`YEN_SURFACE_ID is not a UUID (got ${String(surfaceId)})`);
		return out;
	},
	"EID-no-credentials-in-env": (r) => {
		const out = captureOkOff(r);
		if ((r.shell.credential_names_seen ?? -1) !== 0)
			out.push(
				`credential_names_seen is ${String(r.shell.credential_names_seen)}, not 0`,
			);
		if (r.shell.harness_canary_seen === true)
			out.push("the harness canary is visible in the shell environment");
		return out;
	},
	"EID-no-other-yen-variables": (r) => {
		const out = captureOkOff(r);
		return [...out, ...judgeAllowedYenVariables(r)];
	},
	"EID-yen-welcome-shown": (r) => {
		const out = captureOkOff(r);
		if (r.shell.yen_variables?.YEN_WELCOME_SHOWN !== "1")
			out.push(
				`YEN_WELCOME_SHOWN is ${String(r.shell.yen_variables?.YEN_WELCOME_SHOWN)}, not 1`,
			);
		return out;
	},
	"EID-colorterm": (r) => {
		const out = captureOkOff(r);
		if (r.shell.identity?.COLORTERM !== "truecolor")
			out.push(
				`COLORTERM is ${String(r.shell.identity?.COLORTERM)}, not truecolor`,
			);
		return out;
	},
	"EID-term": (r) => {
		const out = captureOkOff(r);
		if (r.shell.identity?.TERM !== "xterm-yen")
			out.push(`TERM is ${String(r.shell.identity?.TERM)}, not xterm-yen`);
		return out;
	},
	"EID-da1": (r) => {
		const out = captureOkOff(r);
		if (r.shell.replies?.da1 !== REFERENCE_REPLY_DA1)
			out.push(
				`da1 reply is ${String(r.shell.replies?.da1)}, not the reference`,
			);
		return out;
	},
	"EID-da2": (r) => {
		const out = captureOkOff(r);
		if (r.shell.replies?.da2 !== REFERENCE_REPLY_DA2)
			out.push(
				`da2 reply is ${String(r.shell.replies?.da2)}, not the reference`,
			);
		return out;
	},
	"EID-login-shell-chain": (r) => {
		const out = captureOkOff(r);
		if (r.shell.login !== true) out.push("shell is not login");
		if (r.shell.interactive !== true) out.push("shell is not interactive");
		const tree = descendants(r);
		if (!treeNames(tree, "login")) out.push("process tree has no login");
		if (!treeNames(tree, "zsh")) out.push("process tree has no zsh");
		if (treeNames(tree, "zmx")) out.push("process tree lists zmx");
		return out;
	},
	"EID-term-program": (r) => {
		const out = captureOkOff(r);
		if (r.shell.identity?.TERM_PROGRAM !== "yen")
			out.push(
				`TERM_PROGRAM is ${String(r.shell.identity?.TERM_PROGRAM)}, not yen`,
			);
		return out;
	},
	"EID-term-program-version": (r) => {
		const out = captureOkOff(r);
		const version = r.shell.identity?.TERM_PROGRAM_VERSION ?? undefined;
		out.push(...marketingVersion(version));
		const yenVersion = r.shell.yen_variables?.YEN_VERSION;
		if (version && yenVersion && version !== yenVersion)
			out.push(
				`TERM_PROGRAM_VERSION is ${version}, YEN_VERSION is ${String(yenVersion)}`,
			);
		return out;
	},
	"EID-terminfo": (r) => {
		const out = captureOkOff(r);
		out.push(
			...verifyCopyPath(
				r.shell.identity?.TERMINFO ?? undefined,
				"/Contents/Resources/terminfo",
			),
		);
		return out;
	},
	"EID-xtversion": (r) => {
		const out = captureOkOff(r);
		if (r.shell.replies?.xtversion !== REFERENCE_REPLY_XTVERSION)
			out.push(
				`xtversion reply is ${String(r.shell.replies?.xtversion)}, not the reference`,
			);
		return out;
	},
	"EID-yen-bin-dir": (r) => {
		const out = captureOkOff(r);
		const binDir = r.shell.yen_variables?.YEN_BIN_DIR;
		out.push(...verifyCopyPath(binDir, "/Contents/Resources/bin"));
		if (r.shell.yen_cli_exit !== 0)
			out.push(
				`$YEN_BIN_DIR/yen version exited ${String(r.shell.yen_cli_exit)}`,
			);
		const cliVersion = r.shell.yen_cli_version;
		if (!cliVersion?.startsWith("yen "))
			out.push(`yen version output is ${String(cliVersion)}, not yen x.y`);
		return out;
	},
	"EID-yen-ide-last-status": (r) => {
		const out = captureOkOff(r);
		if (r.shell.yen_variables?.YEN_IDE_LAST_STATUS !== "0")
			out.push(
				`YEN_IDE_LAST_STATUS is ${String(r.shell.yen_variables?.YEN_IDE_LAST_STATUS)}, not 0`,
			);
		return out;
	},
	"EID-yen-resources-dir": (r) => {
		const out = captureOkOff(r);
		out.push(
			...verifyCopyPath(
				r.shell.yen_variables?.YEN_RESOURCES_DIR,
				"/Contents/Resources/yen",
			),
		);
		return out;
	},
	"EID-yen-shell-features": (r) => {
		const out = captureOkOff(r);
		if (shellFeatures(r) !== DEFAULT_SHELL_FEATURES)
			out.push(
				`YEN_SHELL_FEATURES is ${shellFeatures(r) || "(missing)"}, not ${DEFAULT_SHELL_FEATURES}`,
			);
		return out;
	},
	"EID-yen-surface-id": (r) => {
		const out = captureOkOff(r);
		if (r.shell.yen_variables?.YEN_SURFACE_ID !== "<uuid>")
			out.push(
				`YEN_SURFACE_ID is ${String(r.shell.yen_variables?.YEN_SURFACE_ID)}, not a UUID`,
			);
		return out;
	},
	"EID-yen-version": (r) => {
		const out = captureOkOff(r);
		const yenVersion = r.shell.yen_variables?.YEN_VERSION;
		const termVersion = r.shell.identity?.TERM_PROGRAM_VERSION ?? undefined;
		out.push(...marketingVersion(yenVersion));
		if (yenVersion && termVersion && yenVersion !== termVersion)
			out.push(
				`YEN_VERSION is ${yenVersion}, TERM_PROGRAM_VERSION is ${termVersion}`,
			);
		return out;
	},
};

/** Matrix row id → capture file that backs its judge. */
export const RUNTIME_CAPTURE_EVIDENCE: Record<string, string> = {
	"ESS-default-off-in-other-identities": CAPTURE_OFF,
	"ESS-marker-never-reaches-shell": CAPTURE_ON,
	"ECA-shell-entry-bash": CAPTURE_BASH,
	"ECA-shell-entry-zsh": CAPTURE_OFF,
	"ECA-feature-cursor": CAPTURE_OFF,
	"ECA-feature-title": CAPTURE_OFF,
	"ECA-hook-osc133": CAPTURE_OFF,
	"ECA-hook-report-pwd": CAPTURE_OFF,
	"ECA-reload": CAPTURE_OFF,
	"ECA-web-status": CAPTURE_OFF,
	"ECA-feature-sudo": CAPTURE_OFF,
	"ECA-welcome-once": CAPTURE_OFF,
	"ECA-y-cd-on-quit": CAPTURE_OFF,
	"ECA-web-open": CAPTURE_OFF,
	"ECA-web-open-split": CAPTURE_OFF,
	"ECA-web-stateful-targets": CAPTURE_OFF,
	"ECA-terminal-links": CAPTURE_OFF,
	"ECA-pane-report-applied": CAPTURE_OFF,
	"ECA-feature-path": CAPTURE_OFF,
	"ESS-login-shell-under-zmx": CAPTURE_ON,
	"ESS-surface-id-is-uuid": CAPTURE_ON,
	"EID-no-credentials-in-env": CAPTURE_OFF,
	"EID-no-other-yen-variables": CAPTURE_OFF,
	"EID-yen-welcome-shown": CAPTURE_OFF,
	"EID-colorterm": CAPTURE_OFF,
	"EID-da1": CAPTURE_OFF,
	"EID-da2": CAPTURE_OFF,
	"EID-login-shell-chain": CAPTURE_OFF,
	"EID-term": CAPTURE_OFF,
	"EID-term-program": CAPTURE_OFF,
	"EID-term-program-version": CAPTURE_OFF,
	"EID-terminfo": CAPTURE_OFF,
	"EID-xtversion": CAPTURE_OFF,
	"EID-yen-bin-dir": CAPTURE_OFF,
	"EID-yen-ide-last-status": CAPTURE_OFF,
	"EID-yen-resources-dir": CAPTURE_OFF,
	"EID-yen-shell-features": CAPTURE_OFF,
	"EID-yen-surface-id": CAPTURE_OFF,
	"EID-yen-version": CAPTURE_OFF,
};

export const RUNTIME_CAPTURE_ROW_SETS: Record<string, string> = {
	"ESS-default-off-in-other-identities": "entry-sessions",
	"ESS-marker-never-reaches-shell": "entry-sessions",
	"ECA-shell-entry-bash": "entry-shell-cli",
	"ECA-shell-entry-zsh": "entry-shell-cli",
	"ECA-feature-cursor": "entry-shell-cli",
	"ECA-feature-title": "entry-shell-cli",
	"ECA-hook-osc133": "entry-shell-cli",
	"ECA-hook-report-pwd": "entry-shell-cli",
	"ECA-reload": "entry-shell-cli",
	"ECA-web-status": "entry-shell-cli",
	"ECA-feature-sudo": "entry-shell-cli",
	"ECA-welcome-once": "entry-shell-cli",
	"ECA-y-cd-on-quit": "entry-shell-cli",
	"ECA-web-open": "entry-shell-cli",
	"ECA-web-open-split": "entry-shell-cli",
	"ECA-web-stateful-targets": "entry-shell-cli",
	"ECA-terminal-links": "entry-shell-cli",
	"ECA-pane-report-applied": "entry-shell-cli",
	"ECA-feature-path": "entry-shell-cli",
	"ESS-login-shell-under-zmx": "entry-sessions",
	"ESS-surface-id-is-uuid": "entry-sessions",
	"EID-no-credentials-in-env": "entry-identity",
	"EID-no-other-yen-variables": "entry-identity",
	"EID-yen-welcome-shown": "entry-identity",
	"EID-colorterm": "entry-identity",
	"EID-da1": "entry-identity",
	"EID-da2": "entry-identity",
	"EID-login-shell-chain": "entry-identity",
	"EID-term": "entry-identity",
	"EID-term-program": "entry-identity",
	"EID-term-program-version": "entry-identity",
	"EID-terminfo": "entry-identity",
	"EID-xtversion": "entry-identity",
	"EID-yen-bin-dir": "entry-identity",
	"EID-yen-ide-last-status": "entry-identity",
	"EID-yen-resources-dir": "entry-identity",
	"EID-yen-shell-features": "entry-identity",
	"EID-yen-surface-id": "entry-identity",
	"EID-yen-version": "entry-identity",
};

export function runtimeCaptureFindings(
	capture: RuntimeCapture,
	judgeIds: string[],
): { id: string; findings: string[] }[] {
	return judgeIds.map((id) => {
		const judge = RUNTIME_CAPTURE_JUDGES[id];
		if (!judge) throw new Error(`no runtime capture judge for ${id}`);
		return { id, findings: judge(capture) };
	});
}

export function runtimeCaptureJudgeIdsForFile(path: string): string[] {
	return Object.entries(RUNTIME_CAPTURE_EVIDENCE)
		.filter(([, p]) => p === path)
		.map(([id]) => id);
}

export const PROVISIONAL_NOTE_OFF =
	"Provisional: the capture ran with persistent sessions off (rebuild/captures/candidate-runtime.json → fixture.persistent_sessions); repeat with sessions on before freezing.";

export const PROVISIONAL_NOTE_ON =
	"Provisional: the capture ran with persistent sessions on (rebuild/captures/candidate-runtime-sessions-on.json → fixture.persistent_sessions); repeat after the Phase 2 isolation proof before freezing.";

export const PROVISIONAL_NOTE_BASH =
	"Provisional: the capture ran with command = /bin/bash (rebuild/captures/candidate-runtime-bash.json → fixture.entry_shell); repeat after the Phase 2 isolation proof before freezing.";
