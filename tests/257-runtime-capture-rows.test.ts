import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	RUNTIME_CAPTURE_EVIDENCE,
	RUNTIME_CAPTURE_JUDGES,
	RUNTIME_CAPTURE_ROW_SETS,
	type RuntimeCapture,
	runtimeCaptureFindings,
	runtimeCaptureJudgeIdsForFile,
} from "../scripts/rebuild/lib/runtime-capture-judges";

const root = join(import.meta.dir, "..");
const captureOff = JSON.parse(
	readFileSync(join(root, "rebuild/captures/candidate-runtime.json"), "utf8"),
) as RuntimeCapture;

describe("runtime capture judges", () => {
	test("the committed candidate capture satisfies every sessions-off judge", () => {
		const ids = runtimeCaptureJudgeIdsForFile(
			"rebuild/captures/candidate-runtime.json",
		);
		for (const { findings } of runtimeCaptureFindings(captureOff, ids)) {
			expect(findings).toEqual([]);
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
			"ECA-web-open",
			"ECA-web-open-split",
			"ECA-web-stateful-targets",
			"ECA-web-status",
			"ECA-welcome-once",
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
			"EID-yen-ide-last-status",
			"EID-yen-resources-dir",
			"EID-yen-shell-features",
			"EID-yen-surface-id",
			"EID-yen-version",
			"EID-yen-welcome-shown",
			"ESS-default-off-in-other-identities",
		]);
	});

	test("the committed bash entry capture satisfies the bash judge", () => {
		const path = "rebuild/captures/candidate-runtime-bash.json";
		if (!existsSync(join(root, path))) return;
		const captureBash = JSON.parse(
			readFileSync(join(root, path), "utf8"),
		) as RuntimeCapture;
		const ids = runtimeCaptureJudgeIdsForFile(path);
		expect(ids.sort()).toEqual(["ECA-shell-entry-bash"]);
		for (const { findings } of runtimeCaptureFindings(captureBash, ids)) {
			expect(findings).toEqual([]);
		}
	});

	test("the committed sessions-on capture satisfies every sessions-on judge", () => {
		const path = "rebuild/captures/candidate-runtime-sessions-on.json";
		if (!existsSync(join(root, path))) return;
		const captureOn = JSON.parse(
			readFileSync(join(root, path), "utf8"),
		) as RuntimeCapture;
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
