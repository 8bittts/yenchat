import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	RUNTIME_CAPTURE_JUDGES,
	type RuntimeCapture,
	runtimeCaptureFindings,
} from "../scripts/rebuild/lib/runtime-capture-judges";

const root = join(import.meta.dir, "..");
const capture = JSON.parse(
	readFileSync(join(root, "rebuild/captures/candidate-runtime.json"), "utf8"),
) as RuntimeCapture;

describe("runtime capture judges", () => {
	test("the committed candidate capture satisfies every judge", () => {
		for (const { findings } of runtimeCaptureFindings(capture)) {
			expect(findings).toEqual([]);
		}
		expect(Object.keys(RUNTIME_CAPTURE_JUDGES).sort()).toEqual([
			"ECA-shell-entry-zsh",
			"ESS-default-off-in-other-identities",
			"ESS-marker-never-reaches-shell",
		]);
	});

	test("ESS-default-off fails when zmx appears in the process tree", () => {
		const bad: RuntimeCapture = {
			...capture,
			process: { descendants: ["login", "zmx", "zsh"] },
		};
		const row = runtimeCaptureFindings(bad).find(
			(r) => r.id === "ESS-default-off-in-other-identities",
		);
		expect(row?.findings).toContain("process tree lists zmx");
	});
});
