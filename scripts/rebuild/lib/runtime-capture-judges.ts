// Which signed-app matrix rows the committed runtime capture answers
// (`rebuild/captures/candidate-runtime.json` from 04-capture-runtime.ts --app).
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
	};
}

const VERIFY = "com.yenchat.yenverify";
const MARKER_VARS = [
	"YEN_PERSISTENT_SESSION",
	"YEN_PERSISTENT_SESSION_ZMX",
	"YEN_REMOTE_PANE",
] as const;

function captureOk(r: RuntimeCapture): string[] {
	const out: string[] = [];
	if (r.copy.bundle_identifier !== VERIFY)
		out.push(`bundle_identifier is ${r.copy.bundle_identifier}, not ${VERIFY}`);
	if (!String(r.fixture.persistent_sessions).includes("off"))
		out.push("persistent sessions were not off");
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

function descendants(r: RuntimeCapture): string[] {
	return r.process.descendants ?? [];
}

export const RUNTIME_CAPTURE_JUDGES: Record<
	string,
	(r: RuntimeCapture) => string[]
> = {
	"ESS-default-off-in-other-identities": (r) => {
		const out = captureOk(r);
		const tree = descendants(r);
		if (!tree.includes("login")) out.push("process tree has no login");
		if (!tree.includes("zsh")) out.push("process tree has no zsh");
		if (tree.includes("zmx")) out.push("process tree lists zmx");
		return out;
	},
	"ESS-marker-never-reaches-shell": (r) => {
		const out = captureOk(r);
		const names = new Set(r.shell.environment_names);
		for (const name of MARKER_VARS) {
			if (names.has(name)) out.push(`${name} is in the shell environment`);
		}
		return out;
	},
	"ECA-shell-entry-zsh": (r) => {
		const out = captureOk(r);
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
};

export const RUNTIME_CAPTURE_ROW_SETS: Record<string, string> = {
	"ESS-default-off-in-other-identities": "entry-sessions",
	"ESS-marker-never-reaches-shell": "entry-sessions",
	"ECA-shell-entry-zsh": "entry-shell-cli",
};

export function runtimeCaptureFindings(
	capture: RuntimeCapture,
): { id: string; findings: string[] }[] {
	return Object.entries(RUNTIME_CAPTURE_JUDGES).map(([id, judge]) => ({
		id,
		findings: judge(capture),
	}));
}
