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
import { terminalLinkFacts } from "../scripts/rebuild/lib/terminal-link-facts";

const root = join(import.meta.dir, "..");
const captureOff = JSON.parse(
	readFileSync(join(root, "rebuild/captures/candidate-runtime.json"), "utf8"),
) as RuntimeCapture;

/** What the committed capture shows of the hand-offs: neither delivery was observed. */
const HANDOFF_UNOBSERVED = (["https", "mailto"] as const).map((scheme) => {
	const recorded = (captureOff.shell as Record<string, unknown>)[
		`yen_terminal_link_${scheme}_handoff`
	];
	return `the ${scheme} click's delivery to its default handler (recorded: ${String(recorded)})`;
});

/** A hand-off record in which both clicks reached their default handler. */
const HANDOFF_DELIVERED = {
	yen_terminal_link_handoff_recorded: true,
	yen_terminal_link_handoff_stuck: 0,
	yen_terminal_link_handoff_foreign_holders: 0,
	yen_terminal_link_https_handoff: "started the default handler",
	yen_terminal_link_mailto_handoff: "started the default handler",
};

describe("runtime capture judges", () => {
	test("the host sessions-off capture backs only the web and link rows, and satisfies them but the hand-off half of terminal links", () => {
		const ids = runtimeCaptureJudgeIdsForFile(
			"rebuild/captures/candidate-runtime.json",
		);
		for (const { id, findings } of runtimeCaptureFindings(captureOff, ids)) {
			expect(findings).toEqual(
				id === "ECA-terminal-links" ? HANDOFF_UNOBSERVED : [],
			);
		}
		expect(ids.sort()).toEqual([
			"ECA-terminal-links",
			"ECA-web-open",
			"ECA-web-open-split",
			"ECA-web-stateful-targets",
			"ECA-web-status",
		]);
	});

	test("the guest sessions-off record satisfies every sessions-off judge it backs", () => {
		const path = "rebuild/captures/guest/candidate-runtime.json";
		const ids = runtimeCaptureJudgeIdsForFile(path);
		// The record holds the IDE-era candidate, whose shell still exported
		// YEN_IDE_LAST_STATUS; 2.000 exports six YEN_ names, so that one judge
		// waits for the next signed build's capture and fails on nothing else.
		const waits = "EID-no-other-yen-variables";
		for (const { id, findings } of runtimeCaptureFindings(
			loadRuntimeCapture(root, path),
			ids,
		)) {
			if (id === waits) {
				expect(findings).toHaveLength(1);
				expect(String(findings[0])).toContain("YEN_IDE_LAST_STATUS");
				continue;
			}
			expect(`${id}: ${findings.join("; ")}`).toBe(`${id}: `);
		}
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
			"EID-yen-welcome-shown",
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

	test("every judge id has evidence path and set metadata", () => {
		for (const id of Object.keys(RUNTIME_CAPTURE_JUDGES)) {
			expect(RUNTIME_CAPTURE_EVIDENCE[id]).toBeString();
			expect(RUNTIME_CAPTURE_ROW_SETS[id]).toBeString();
		}
	});

	test("the committed capture shows the in-YEN half of terminal links and not the hand-offs", () => {
		const row = runtimeCaptureFindings(captureOff, ["ECA-terminal-links"]).find(
			(r) => r.id === "ECA-terminal-links",
		);
		// The committed capture saw neither delivery; a record that did would pass the row.
		expect(HANDOFF_UNOBSERVED.join("\n")).not.toContain(
			"started the default handler",
		);
		expect(row?.findings).toEqual(HANDOFF_UNOBSERVED);
		const delivered: RuntimeCapture = {
			...captureOff,
			shell: { ...captureOff.shell, ...HANDOFF_DELIVERED },
		};
		expect(
			runtimeCaptureFindings(delivered, ["ECA-terminal-links"])[0]?.findings,
		).toEqual([]);
	});

	test("ECA-terminal-links fails when capture on does not open the window", () => {
		const bad: RuntimeCapture = {
			...captureOff,
			shell: {
				...captureOff.shell,
				yen_terminal_link_harness_recorded: true,
				yen_terminal_link_defaults_off: true,
				yen_terminal_link_off_window_closed: true,
				yen_terminal_link_off_split_closed: true,
				yen_terminal_link_capture_window_open: false,
				yen_terminal_link_capture_split_closed: true,
				yen_terminal_link_split_both_open: true,
				yen_terminal_link_mailto_window_closed: true,
				yen_terminal_link_mailto_split_closed: true,
			},
		};
		const row = runtimeCaptureFindings(bad, ["ECA-terminal-links"]).find(
			(r) => r.id === "ECA-terminal-links",
		);
		expect(row?.findings).toContain(
			"with capture on, cmd-click on https did not open the browser window",
		);
	});

	const LINK_RUN = [
		"capture_point=0 capture_grid=80x24 capture_window=open capture_split=closed",
		"defaults_capture=absent defaults_split=absent",
		"off_point=0 off_grid=80x24 off_window=closed off_split=closed",
		"off_control_point=0 off_control_window=open off_control_split=closed",
		"split_point=0 split_grid=49x17 split_window=closed split_split=open",
		"mailto_control_point=0 mailto_control_grid=80x24 mailto_control_window=open mailto_control_split=closed",
		"mailto_point=0 mailto_grid=80x24 mailto_window=closed mailto_split=closed",
	];

	function linkFindings(lines: string[]): string[] {
		const bad: RuntimeCapture = {
			...captureOff,
			shell: {
				...captureOff.shell,
				...HANDOFF_DELIVERED,
				...terminalLinkFacts(lines.join("\n")),
			},
		};
		return (
			runtimeCaptureFindings(bad, ["ECA-terminal-links"]).find(
				(r) => r.id === "ECA-terminal-links",
			)?.findings ?? ["no row"]
		);
	}

	test("ECA-terminal-links passes a run with both positive controls on the same point", () => {
		expect(linkFindings(LINK_RUN)).toEqual([]);
	});

	test("ECA-terminal-links fails a negative with no positive control on its point", () => {
		const offElsewhere = LINK_RUN.map((l) =>
			l.replace("off_control_point=0", "off_control_point=1"),
		);
		expect(linkFindings(offElsewhere)).toContain(
			"the capture-off click had no positive control on the same point in the same launch",
		);
		const offMissed = LINK_RUN.map((l) =>
			l.replace("off_control_window=open", "off_control_window=closed"),
		);
		expect(linkFindings(offMissed)).toContain(
			"the capture-off click had no positive control on the same point in the same launch",
		);
		const mailtoElsewhere = LINK_RUN.map((l) =>
			l.replace("mailto_point=0", "mailto_point=1"),
		);
		expect(linkFindings(mailtoElsewhere)).toContain(
			"the mailto click had no positive control on the same point in the same launch",
		);
		const mailtoGrid = LINK_RUN.map((l) =>
			l.replace("mailto_grid=80x24", "mailto_grid=100x30"),
		);
		expect(linkFindings(mailtoGrid)).toContain(
			"the mailto click had no positive control on the same point in the same launch",
		);
		const mailtoControlMissed = LINK_RUN.map((l) =>
			l.replace("mailto_control_window=open", "mailto_control_window=closed"),
		);
		expect(linkFindings(mailtoControlMissed)).toContain(
			"the mailto click had no positive control on the same point in the same launch",
		);
		// Run 2's shape: the split click in the first window stood in for the
		// control of a mailto click in a window of another grid.
		const run2 = LINK_RUN.filter((l) => !l.startsWith("mailto_control_")).map(
			(l) => l.replace("split_grid=49x17", "split_grid=80x24"),
		);
		expect(linkFindings(run2)).toContain(
			"the mailto click had no positive control on the same point in the same launch",
		);
	});

	test("ECA-terminal-links fails when the off click ran with the keys written", () => {
		const written = LINK_RUN.map((l) =>
			l.replace("defaults_capture=absent", "defaults_capture=0"),
		);
		expect(linkFindings(written)).toContain(
			"Open Links in YEN and Open the Browser in a Split were not both off by default",
		);
	});

	test("the old harness output, with no controls, fails the judge", () => {
		const old = [
			"defaults_capture=0",
			"defaults_split=0",
			"off_window=closed",
			"off_split=closed",
			"capture_window=open",
			"capture_split=closed",
			"split_window=closed",
			"split_split=open",
			"mailto_window=closed",
			"mailto_split=closed",
		];
		const findings = linkFindings(old);
		expect(findings).toContain(
			"the capture-off click had no positive control on the same point in the same launch",
		);
		expect(findings).toContain(
			"the mailto click had no positive control on the same point in the same launch",
		);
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
		const text = readFileSync(
			join(root, "rebuild/captures/candidate-runtime.json"),
			"utf8",
		);
		const record = JSON.parse(text) as Record<string, unknown>;
		expect(text).toBe(canonicalJson(record));
		expect(record.facts_sha256).toBe(factsDigest(record));
	});

	test("EID-xtversion takes the engine's three-part form of the app's own version", () => {
		const base = loadRuntimeCapture(
			root,
			"rebuild/captures/guest/candidate-runtime.json",
		);
		const findings = (version: string, engine: string) =>
			runtimeCaptureFindings(
				{
					...base,
					shell: {
						...base.shell,
						replies: {
							...base.shell.replies,
							xtversion: `\\x1bP>|yen ${engine}\\x1b\\`,
						},
						yen_variables: {
							...base.shell.yen_variables,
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
