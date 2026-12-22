// Which signed-app matrix rows the committed guest runtime captures answer
// (rebuild/captures/guest/ from 102-guest-runtime-capture.ts).
// Each judge returns human-readable failures; an empty list means the row passes.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { RELEASE_DOMAIN_PLIST, type ReleaseDomainFacts } from "./guest-capture";

export interface RuntimeCapture {
	copy: { bundle_identifier: string };
	cleanup: {
		descendants_left: number;
		yenverify_left: number;
		preferences_restored: boolean;
	};
	fixture: { entry_shell?: string; persistent_sessions: string };
	launch: { probe_completed: boolean; copy_executable?: string };
	operator_state: { changed_paths: number; changed?: string[] };
	/** A guest record's capture block (`lib/guest-capture.ts`); host records carry no host "guest". */
	capture?: {
		host?: string;
		isolation_record?: string;
		run_problems?: string[];
		provisional?: boolean;
	};
	/** A guest record's runner block (`102-guest-runtime-capture.ts`). */
	guest?: {
		cleanup?: { deleted?: boolean | undefined };
		release_domain?: {
			before?: ReleaseDomainFacts;
			after?: ReleaseDomainFacts;
		};
	};
	/** Not in the record: the judgment of its named isolation record, attached by `loadRuntimeCapture`. */
	guest_isolation?: { domain?: string | undefined };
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
		yen_reload_other_exit?: number | null;
		yen_reload_other_not_running?: boolean;
		yen_sudo_function_loaded?: boolean;
		yen_sudo_stub_calls?: string[][];
		yen_y_function_loaded?: boolean;
		yen_browse_function_loaded?: boolean;
		yen_y_cd_pwd?: string | null;
		yen_pane_cwd_exit?: number | null;
		yen_osc133_ps1_has_a?: boolean;
		yen_osc133_has_c?: boolean;
		yen_osc133_has_d0?: boolean;
		yen_osc133_has_d1?: boolean;
		yen_osc7_spaced_unescaped?: boolean;
		yen_cd_spaced_pwd?: string | null;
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
const GUEST_OFF = "rebuild/captures/guest/candidate-runtime.json";
const GUEST_ON = "rebuild/captures/guest/candidate-runtime-sessions-on.json";
const GUEST_BASH = "rebuild/captures/guest/candidate-runtime-bash.json";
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

/**
 * The named cause for the run guard's one changed path in a guest run: the
 * copy's Dock tile plug-in writes the stand-in release domain, which a guest
 * cannot isolate. It holds only when the record proves all of it: the changed
 * paths are exactly the release plist; the domain was absent before the launch
 * or held only the keys it holds after plus CustomYENIcon; it gained no key;
 * both readings and the plist's size after are recorded; and the app's guest
 * isolation record judges the domain not isolated. A host record never meets
 * it, because there the domain is the operator's own.
 */
export const DOCK_TILE_RELEASE_DOMAIN = "dock-tile-release-domain";
const DOCK_TILE_REMOVED_KEY = "CustomYENIcon";

function readingProblems(
	label: string,
	facts: ReleaseDomainFacts | undefined,
): string[] {
	if (!facts) return [`no ${label} reading`];
	const out: string[] = [];
	if (facts.state !== "present" && facts.state !== "absent")
		out.push(`no ${label} state`);
	if (facts.keys === null || !Array.isArray(facts.keys))
		out.push(`no ${label} keys`);
	if (facts.state === "present" && typeof facts.bytes !== "number")
		out.push(`no ${label} plist size`);
	return out;
}

function keyProblems(
	before: ReleaseDomainFacts,
	after: ReleaseDomainFacts,
): string[] {
	const had = new Set(before.state === "present" ? (before.keys ?? []) : []);
	const has = new Set(after.state === "present" ? (after.keys ?? []) : []);
	const gained = [...has].filter((k) => !had.has(k));
	const lost = [...had].filter(
		(k) => !has.has(k) && k !== DOCK_TILE_REMOVED_KEY,
	);
	return [
		...(gained.length > 0 ? [`the domain gained ${gained.join(", ")}`] : []),
		...(lost.length > 0 ? [`the domain lost ${lost.join(", ")}`] : []),
	];
}

/** Why the cause does not hold for this record; empty when it holds. */
export function dockTileReleaseDomainCause(r: RuntimeCapture): string[] {
	if (r.capture?.host !== "guest") return ["the record is not a guest record"];
	const out: string[] = [];
	const changed = r.operator_state.changed;
	if (
		!Array.isArray(changed) ||
		changed.length !== 1 ||
		changed[0] !== RELEASE_DOMAIN_PLIST ||
		r.operator_state.changed_paths !== 1
	)
		out.push(
			`the changed paths are ${Array.isArray(changed) ? changed.join(", ") : "not recorded"}, not only ${RELEASE_DOMAIN_PLIST}`,
		);
	const domain = r.guest?.release_domain;
	const readings = [
		...readingProblems("before", domain?.before),
		...readingProblems("after", domain?.after),
	];
	out.push(...readings);
	if (readings.length === 0 && domain?.before && domain.after)
		out.push(...keyProblems(domain.before, domain.after));
	if (r.guest_isolation?.domain !== "not-isolated")
		out.push(
			`the isolation record judges the domain ${String(r.guest_isolation?.domain ?? "nothing")}, not not-isolated`,
		);
	return out;
}

/** The record with a guest record's isolation judgment attached from the file it names. */
function attachGuestIsolation(r: RuntimeCapture, root: string): RuntimeCapture {
	const named = r.capture?.host === "guest" ? r.capture.isolation_record : "";
	if (!named) return r;
	const iso = JSON.parse(readFileSync(join(root, named), "utf8")) as {
		judgment?: { domain?: string };
	};
	return { ...r, guest_isolation: { domain: iso.judgment?.domain } };
}

/** A capture record, with a guest record's isolation judgment attached from the file it names. */
export function loadRuntimeCapture(root: string, path: string): RuntimeCapture {
	const r = JSON.parse(
		readFileSync(join(root, path), "utf8"),
	) as RuntimeCapture;
	return attachGuestIsolation(r, root);
}

/** The run problems the copy's write of the release plist gives a guest run: the capture's line, then the run guard's. */
export const GUEST_RUN_GUARD_LINES = [
	`operator state changed: ${RELEASE_DOMAIN_PLIST}`,
	`run guard: operator root changed: $HOME/${RELEASE_DOMAIN_PLIST}`,
] as const;

export interface GuestMark {
	provisional: boolean;
	explained_by: { cause: string; problems: string[] } | null;
}

/**
 * A guest record's provisional mark: false only when the clone was deleted and
 * every run problem is one of the run guard's two lines for the release plist,
 * explained by dock-tile-release-domain from the record's own facts. Any other
 * problem, an unmet condition or a missing cleanup fact keeps the mark.
 */
export function guestMark(r: RuntimeCapture): GuestMark {
	const problems = r.capture?.run_problems ?? [];
	const deleted = r.guest?.cleanup?.deleted === true;
	const known: readonly string[] = GUEST_RUN_GUARD_LINES;
	if (!deleted) return { provisional: true, explained_by: null };
	if (problems.length === 0) return { provisional: false, explained_by: null };
	const explained =
		problems.every((p) => known.includes(p)) &&
		dockTileReleaseDomainCause(r).length === 0;
	return explained
		? {
				provisional: false,
				explained_by: {
					cause: DOCK_TILE_RELEASE_DOMAIN,
					problems: [...problems],
				},
			}
		: { provisional: true, explained_by: null };
}

/** The record with its capture block's mark derived from its facts and the isolation record it names; the run problems stay. */
export function withGuestMark(
	record: Record<string, unknown>,
	root: string,
): Record<string, unknown> {
	const { guest_isolation: _attached, ...plain } = record;
	const mark = guestMark(
		attachGuestIsolation(plain as unknown as RuntimeCapture, root),
	);
	const { explained_by: _old, ...capture } = (plain.capture ?? {}) as Record<
		string,
		unknown
	>;
	return {
		...plain,
		capture: {
			...capture,
			provisional: mark.provisional,
			...(mark.explained_by ? { explained_by: mark.explained_by } : {}),
		},
	};
}

function operatorStateFindings(r: RuntimeCapture): string[] {
	if (r.operator_state.changed_paths === 0) return [];
	const unmet = dockTileReleaseDomainCause(r);
	if (unmet.length === 0) return [];
	const out = [
		`operator state changed (${r.operator_state.changed_paths} paths)`,
	];
	if (r.capture?.host === "guest")
		out.push(`${DOCK_TILE_RELEASE_DOMAIN} does not hold: ${unmet.join("; ")}`);
	return out;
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
	out.push(...operatorStateFindings(r));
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
	"YEN_RESOURCES_DIR",
	"YEN_SHELL_FEATURES",
	"YEN_SURFACE_ID",
	"YEN_VERSION",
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
/**
 * YEN's default features and the fixture's sudo, in the engine's sorted order.
 * The engine patch shell-integration-cursor-default turns cursor off.
 */
const DEFAULT_SHELL_FEATURES = "path,sudo,title";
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

/** The engine's reply for an app version: X.0.<track>, as get_version_semver in scripts/lib/version-utils.sh. */
function xtversionReply(version: string | undefined): string | null {
	const m = /^([1-9]\d*)\.(\d{3})$/.exec(version ?? "");
	return m ? `\\x1bP>|yen ${m[1]}.0.${Number(m[2])}\\x1b\\` : null;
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

/**
 * What the product's sudo function passes for each fixture call. The
 * requirement is `builtin command sudo --preserve-env=TERMINFO "$@"`, or
 * `"$@"` alone when -e or --edit comes before the first operand, in the
 * zsh shell integration (`yen-integration.zsh`); the function is the same
 * at the reference app commit and at the candidate.
 */
const SUDO_CALLS: [string, string[]][] = [
	["sudo ls", ["--preserve-env=TERMINFO", "ls"]],
	["sudo -e f", ["-e", "f"]],
	["sudo --edit g", ["--edit", "g"]],
];

function judgeSudoStubCalls(calls: string[][]): string[] {
	const out: string[] = [];
	if (calls.length !== SUDO_CALLS.length)
		out.push(
			`the sudo stub recorded ${String(calls.length)} calls, not ${String(SUDO_CALLS.length)}`,
		);
	SUDO_CALLS.forEach(([name, want], i) => {
		const got = calls[i];
		if (!got) return;
		if (got.length !== want.length || got.some((arg, j) => arg !== want[j]))
			out.push(`${name} passed ${got.join("|")}, not ${want.join("|")}`);
	});
	return out;
}

export const RUNTIME_CAPTURE_APPLY_SLICE_NOTES: Record<string, string> = {
	"ESS-surface-id-is-uuid":
		"The committed verify capture proves YEN_SURFACE_ID matches ZMX_SESSION on first attach only; relaunch and the split header still need the disposable-user fixture.",
	"ECA-feature-cursor":
		"The capture proves the feature is off; tests/457-prompt-cursor-default.test.ts proves in a scripted zsh and bash pane that the prompt then asks for no shape. The shape on the screen is a step of a person.",
	"ECA-feature-title":
		"The capture only proves the title feature is enabled; abbreviated path and command titles still need a deep-directory fixture.",
	"ECA-hook-osc133":
		"The capture proves OSC 133 C and D;0/D;1 from true and false through yen hooks; OSC 133 B in prompts and jump-to-prompt still need raw pane output.",
	"ECA-hook-report-pwd":
		"The capture proves kitty-shell-cwd OSC 7 after cd into a spaced path; split header and new-split directory still need UI fixtures.",
	"ECA-reload":
		"The capture only proves TERM_PROGRAM=other yen reload exits 1 without signaling; config edit, in-app yen reload, and the reload toast still need a font-size fixture.",
	"ECA-feature-sudo":
		"The capture only proves the argument arrays the sudo wrapper passes for ls, -e and --edit against a stub that logs one line per call; without TERMINFO and a live sudo invocation still need separate fixtures.",
	"ECA-y-cd-on-quit":
		"The capture only proves y cd-after-quit with a stub browse launcher; yazi navigation, browse without cd, and y outside YEN still need their fixtures.",
	"ECA-pane-report-applied":
		"The capture only proves yen pane cwd accepts a directory path; split header, sidebar label, and OSC 7 restore after sleep still need a worktree fixture.",
	"ECA-shell-entry-bash":
		"The capture uses command = direct:/bin/bash --rcfile on a shared Mac because login resets HOME; the fixture rcfile sources yen.bash then records the probe. A second custom rcfile path still needs its own fixture.",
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
		const features = shellFeatures(r);
		if (features === "") out.push("YEN_SHELL_FEATURES is missing");
		if (features.includes("cursor"))
			out.push(`YEN_SHELL_FEATURES turns the cursor feature on: ${features}`);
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
		return [...out, ...judgeSudoStubCalls(r.shell.yen_sudo_stub_calls ?? [])];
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
		const want = xtversionReply(r.shell.yen_variables?.YEN_VERSION);
		if (want === null || r.shell.replies?.xtversion !== want)
			out.push(
				`xtversion reply is ${String(r.shell.replies?.xtversion)}, not ${String(want)}`,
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
	"ESS-default-off-in-other-identities": GUEST_OFF,
	"ESS-marker-never-reaches-shell": GUEST_ON,
	"ECA-shell-entry-bash": GUEST_BASH,
	"ECA-shell-entry-zsh": GUEST_OFF,
	"ECA-feature-cursor": GUEST_OFF,
	"ECA-feature-title": GUEST_OFF,
	"ECA-hook-osc133": GUEST_OFF,
	"ECA-hook-report-pwd": GUEST_OFF,
	"ECA-reload": GUEST_OFF,
	"ECA-feature-sudo": GUEST_OFF,
	"ECA-y-cd-on-quit": GUEST_OFF,
	"ECA-pane-report-applied": GUEST_OFF,
	"ECA-feature-path": GUEST_OFF,
	"ESS-login-shell-under-zmx": GUEST_ON,
	"ESS-surface-id-is-uuid": GUEST_ON,
	"EID-no-credentials-in-env": GUEST_OFF,
	"EID-no-other-yen-variables": GUEST_OFF,
	"EID-colorterm": GUEST_OFF,
	"EID-da1": GUEST_OFF,
	"EID-da2": GUEST_OFF,
	"EID-login-shell-chain": GUEST_OFF,
	"EID-term": GUEST_OFF,
	"EID-term-program": GUEST_OFF,
	"EID-term-program-version": GUEST_OFF,
	"EID-terminfo": GUEST_OFF,
	"EID-xtversion": GUEST_OFF,
	"EID-yen-bin-dir": GUEST_OFF,
	"EID-yen-resources-dir": GUEST_OFF,
	"EID-yen-shell-features": GUEST_OFF,
	"EID-yen-surface-id": GUEST_OFF,
	"EID-yen-version": GUEST_OFF,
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
	"ECA-feature-sudo": "entry-shell-cli",
	"ECA-y-cd-on-quit": "entry-shell-cli",
	"ECA-pane-report-applied": "entry-shell-cli",
	"ECA-feature-path": "entry-shell-cli",
	"ESS-login-shell-under-zmx": "entry-sessions",
	"ESS-surface-id-is-uuid": "entry-sessions",
	"EID-no-credentials-in-env": "entry-identity",
	"EID-no-other-yen-variables": "entry-identity",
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

export const PROVISIONAL_NOTE_GUEST =
	"Provisional: the guest record's capture.provisional is true (a run problem its facts do not explain, or a clone not deleted); rerun before freezing.";
