import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson } from "../scripts/lib/rebuild-data";
import { factsDigest } from "../scripts/rebuild/lib/capture-digest";
import {
	loadRuntimeCapture,
	RUNTIME_CAPTURE_EVIDENCE,
	RUNTIME_CAPTURE_JUDGES,
	RUNTIME_CAPTURE_ROW_SETS,
	type RuntimeCapture,
	runtimeCaptureFindings,
	runtimeCaptureJudgeIdsForFile,
} from "../scripts/rebuild/lib/runtime-capture-judges";

const root = join(import.meta.dir, "..");
const GUEST_OFF = "rebuild/captures/guest/candidate-runtime.json";
/** The sessions-off record as a run that left the operator's state alone. */
const captureOff: RuntimeCapture = {
	...loadRuntimeCapture(root, GUEST_OFF),
	operator_state: { changed_paths: 0, changed: [] },
};

describe("runtime capture judges", () => {
	test("the guest sessions-off record backs these rows", () => {
		const path = "rebuild/captures/guest/candidate-runtime.json";
		const ids = runtimeCaptureJudgeIdsForFile(path);
		expect(ids.sort()).toEqual([
			"ECA-feature-cursor",
			"ECA-feature-path",
			"ECA-feature-sudo",
			"ECA-feature-title",
			"ECA-hook-osc133",
			"ECA-hook-report-pwd",
			"ECA-pane-report-applied",
			"ECA-reload",
			"ECA-shell-entry-zsh",
			"ECA-y-cd-on-quit",
			"EID-colorterm",
			"EID-da1",
			"EID-da2",
			"EID-login-shell-chain",
			"EID-no-credentials-in-env",
			"EID-no-other-yen-variables",
			"EID-term",
			"EID-term-program",
			"EID-term-program-version",
			"EID-terminfo",
			"EID-xtversion",
			"EID-yen-bin-dir",
			"EID-yen-resources-dir",
			"EID-yen-shell-features",
			"EID-yen-surface-id",
			"EID-yen-version",
			"ESS-default-off-in-other-identities",
		]);
	});

	test("the guest bash entry record satisfies the bash judge", () => {
		const path = "rebuild/captures/guest/candidate-runtime-bash.json";
		const captureBash = loadRuntimeCapture(root, path);
		const ids = runtimeCaptureJudgeIdsForFile(path);
		expect(ids.sort()).toEqual(["ECA-shell-entry-bash"]);
		for (const { findings } of runtimeCaptureFindings(captureBash, ids)) {
			expect(findings).toEqual([]);
		}
	});

	test("the guest sessions-on record satisfies every sessions-on judge", () => {
		const path = "rebuild/captures/guest/candidate-runtime-sessions-on.json";
		const captureOn = loadRuntimeCapture(root, path);
		const ids = runtimeCaptureJudgeIdsForFile(path);
		expect(ids.sort()).toEqual([
			"ESS-login-shell-under-zmx",
			"ESS-marker-never-reaches-shell",
			"ESS-surface-id-is-uuid",
		]);
		for (const { findings } of runtimeCaptureFindings(captureOn, ids)) {
			expect(findings).toEqual([]);
		}
	});

	test("ESS-default-off fails when zmx appears in the process tree", () => {
		const bad: RuntimeCapture = {
			...captureOff,
			process: { descendants: ["login", "zmx", "zsh"] },
		};
		const row = runtimeCaptureFindings(bad, [
			"ESS-default-off-in-other-identities",
		]).find((r) => r.id === "ESS-default-off-in-other-identities");
		expect(row?.findings).toContain("process tree lists zmx");
	});

	const findingsOf = (id: string, capture: RuntimeCapture) =>
		runtimeCaptureFindings(capture, [id])[0]?.findings;

	test("a sessions-on judge refuses a run with sessions off", () => {
		const on = loadRuntimeCapture(
			root,
			"rebuild/captures/guest/candidate-runtime-sessions-on.json",
		);
		expect(findingsOf("ESS-login-shell-under-zmx", on)).toEqual([]);
		expect(
			findingsOf("ESS-login-shell-under-zmx", {
				...on,
				fixture: captureOff.fixture,
			}),
		).toContain("persistent sessions were not on");
	});

	test("a variable is absent only from an environment that was read", () => {
		const bash = loadRuntimeCapture(
			root,
			"rebuild/captures/guest/candidate-runtime-bash.json",
		);
		expect(findingsOf("ECA-shell-entry-bash", bash)).toEqual([]);
		expect(
			findingsOf("ECA-shell-entry-bash", {
				...bash,
				shell: { ...bash.shell, environment_names: [] },
			}),
		).toEqual(["the shell environment was not read"]);
	});

	test("no credential in the shell needs a run that looked for the canary", () => {
		const { harness_canary_seen: _, ...shell } = captureOff.shell;
		expect(findingsOf("EID-no-credentials-in-env", captureOff)).toEqual([]);
		expect(
			findingsOf("EID-no-credentials-in-env", { ...captureOff, shell }),
		).toHaveLength(1);
	});

	test("every judge id has evidence path and set metadata", () => {
		for (const id of Object.keys(RUNTIME_CAPTURE_JUDGES)) {
			expect(RUNTIME_CAPTURE_EVIDENCE[id]).toBeString();
			expect(RUNTIME_CAPTURE_ROW_SETS[id]).toBeString();
		}
	});

	function sudoFindings(calls: string[][]): string[] {
		const capture: RuntimeCapture = {
			...captureOff,
			shell: { ...captureOff.shell, yen_sudo_stub_calls: calls },
		};
		return (
			runtimeCaptureFindings(capture, ["ECA-feature-sudo"]).find(
				(r) => r.id === "ECA-feature-sudo",
			)?.findings ?? ["no row"]
		);
	}

	test("ECA-feature-sudo takes the argument arrays both builds' sudo function passes", () => {
		// `builtin command sudo --preserve-env=TERMINFO "$@"`, and `"$@"` alone
		// for -e and --edit, in yen-integration.zsh at the reference and at
		// the candidate.
		const want = [
			["--preserve-env=TERMINFO", "ls"],
			["-e", "f"],
			["--edit", "g"],
		];
		expect(sudoFindings(want).filter((f) => f.startsWith("sudo"))).toEqual([]);
		expect(
			sudoFindings([["--preserve-env=TERMINFO ls"], ["-e f"], ["--edit g"]]),
		).toContain(
			"sudo ls passed --preserve-env=TERMINFO ls, not --preserve-env=TERMINFO|ls",
		);
		expect(
			sudoFindings([
				["--preserve-env=TERMINFO", "ls"],
				["--preserve-env=TERMINFO", "-e", "f"],
				["--edit", "g"],
			]),
		).toContain("sudo -e f passed --preserve-env=TERMINFO|-e|f, not -e|f");
		expect(sudoFindings(want.slice(0, 2))).toContain(
			"the sudo stub recorded 2 calls, not 3",
		);
	});

	test("the committed sessions-off capture is the generator's own text", () => {
		// A hand edit leaves the key order or the facts digest the generator
		// would not write (scripts/rebuild/lib/capture-digest.ts).
		const text = readFileSync(join(root, GUEST_OFF), "utf8");
		const record = JSON.parse(text) as Record<string, unknown>;
		expect(text).toBe(canonicalJson(record));
		expect(record.facts_sha256).toBe(factsDigest(record));
	});

	test("EID-xtversion takes the engine's three-part form of the app's own version", () => {
		const findings = (version: string, engine: string) =>
			runtimeCaptureFindings(
				{
					...captureOff,
					shell: {
						...captureOff.shell,
						replies: {
							...captureOff.shell.replies,
							xtversion: `\\x1bP>|yen ${engine}\\x1b\\`,
						},
						yen_variables: {
							...captureOff.shell.yen_variables,
							YEN_VERSION: version,
						},
					},
				},
				["EID-xtversion"],
			)[0]?.findings;
		// get_version_semver in scripts/lib/version-utils.sh.
		expect(findings("2.000", "2.0.0")).toEqual([]);
		expect(findings("2.013", "2.0.13")).toEqual([]);
		expect(findings("2.000", "1.0.313")).toHaveLength(1);
		expect(findings("2.013", "2.013")).toHaveLength(1);
	});

	test("the shell features are 2.000's defaults and the fixture's sudo: no cursor", () => {
		// The shell-integration-cursor-default patch turns the engine's cursor
		// feature off (tests/457), so the prompt keeps the Settings cursor.
		const findings = (features: string) =>
			runtimeCaptureFindings(
				{
					...captureOff,
					shell: {
						...captureOff.shell,
						yen_variables: {
							...captureOff.shell.yen_variables,
							YEN_SHELL_FEATURES: features,
						},
					},
				},
				["EID-yen-shell-features", "ECA-feature-cursor"],
			).map((row) => row.findings.length);
		expect(findings("path,sudo,title")).toEqual([0, 0]);
		expect(findings("cursor:blink,path,sudo,title")).toEqual([1, 1]);
		expect(findings("")).toEqual([1, 1]);
	});

	test("ECA-shell-entry-zsh fails when deferred init remains after precmd", () => {
		const bad: RuntimeCapture = {
			...captureOff,
			shell: { ...captureOff.shell, yen_deferred_init_gone: false },
		};
		const row = runtimeCaptureFindings(bad, ["ECA-shell-entry-zsh"]).find(
			(r) => r.id === "ECA-shell-entry-zsh",
		);
		expect(row?.findings).toContain(
			"_yen_deferred_init is still defined after the first precmd",
		);
	});
});
