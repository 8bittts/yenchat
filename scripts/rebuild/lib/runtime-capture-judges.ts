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
	fixture: { persistent_sessions: string };
	launch: { probe_completed: boolean };
	operator_state: { changed_paths: number };
	process: { descendants?: string[] };
	shell: {
		environment_names: string[];
		interactive: boolean;
		login: boolean;
		yen_precmd_loaded: boolean;
		yen_bin_dir_seen?: boolean;
		yen_cli_exit?: number | null;
		yen_which?: string | null;
		path_yen_bin_dir_entries?: number;
		zmx_dir_mode?: string | null;
		surface_id_matches_zmx_session?: boolean;
		yen_variables?: Record<string, string>;
	};
}

const VERIFY = "com.yenchat.yenverify";
const CAPTURE_OFF = "rebuild/captures/candidate-runtime.json";
const CAPTURE_ON = "rebuild/captures/candidate-runtime-sessions-on.json";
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
};

/** Matrix row id → capture file that backs its judge. */
export const RUNTIME_CAPTURE_EVIDENCE: Record<string, string> = {
	"ESS-default-off-in-other-identities": CAPTURE_OFF,
	"ESS-marker-never-reaches-shell": CAPTURE_ON,
	"ECA-shell-entry-zsh": CAPTURE_OFF,
	"ECA-feature-path": CAPTURE_OFF,
	"ESS-login-shell-under-zmx": CAPTURE_ON,
};

export const RUNTIME_CAPTURE_ROW_SETS: Record<string, string> = {
	"ESS-default-off-in-other-identities": "entry-sessions",
	"ESS-marker-never-reaches-shell": "entry-sessions",
	"ECA-shell-entry-zsh": "entry-shell-cli",
	"ECA-feature-path": "entry-shell-cli",
	"ESS-login-shell-under-zmx": "entry-sessions",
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
