import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { LANES, treeInvocations } from "../scripts/rebuild/lib/native-lanes";

// A native test that no lane runs proves nothing. tests/139 holds each suite to
// a run list; this file holds the targets, the lanes and each skip condition.

const read = (path: string) =>
	readFileSync(join(import.meta.dir, "..", path), "utf8");
const FOLDERS = [
	"yen-terminal/overlays/macos/Tests",
	"yen-app/inherited/macos/Tests",
];

describe("every native test has a lane", () => {
	test("the test plan enables each test target of the project", () => {
		const targets = [
			...read("yen-app/YEN.xcodeproj/project.pbxproj").matchAll(
				/productName = (\w+);\s+productReference = \w+ \/\* \w+\.xctest \*\//g,
			),
		].map((m) => m[1] ?? "");
		const plan = JSON.parse(read("yen-app/inherited/macos/YEN.xctestplan")) as {
			testTargets: { enabled?: boolean; target: { name: string } }[];
		};
		expect(targets.length).toBeGreaterThan(0);
		expect(
			plan.testTargets
				.filter((t) => t.enabled !== false)
				.map((t) => t.target.name)
				.sort(),
		).toEqual(targets.sort());
	});

	test("each lane runs tests of this checkout", () => {
		expect(LANES.length).toBeGreaterThan(0);
		for (const lane of LANES)
			expect(
				treeInvocations(lane, read).flatMap((i) => i.only_testing).length,
				lane.name,
			).toBeGreaterThan(0);
	});

	test("a native test may skip only for a missing microphone grant", () => {
		const conditions = FOLDERS.flatMap((folder) =>
			readdirSync(join(import.meta.dir, "..", folder), {
				recursive: true,
				encoding: "utf8",
			})
				.filter((name) => name.endsWith(".swift"))
				.flatMap((name) =>
					[
						...read(join(folder, name)).matchAll(
							/\.enabled\(\s*(?:if:)?\s*[^,)]*|\.disabled\(|XCTSkip\w*/g,
						),
					].map((m) => `${name}: ${m[0]}`),
				),
		);
		expect(conditions.length).toBeGreaterThan(0);
		expect(
			conditions.filter(
				(c) =>
					!c.endsWith(
						".enabled(if: DictationTestPermissions.microphoneGranted",
					),
			),
		).toEqual([]);
	});
});
