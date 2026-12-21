import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

// YEN 2.000 requires macOS 27 and builds only with a macOS 27 SDK, so an
// availability test for an earlier system, or for a compiler older than the
// SDK's, has a branch that can never run. The Dictation and Update folders
// belong to other trim slices and are listed in their own contracts.

const macos = join(process.cwd(), "yen-terminal/overlays/macos");
const excluded = [
	/\/Features\/Dictation\//,
	/\/Features\/Update\//,
	/\/Tests\/Settings\/DictationPermissionStateTests\.swift$/,
];

function swiftFiles(dir: string): string[] {
	const out: string[] = [];
	for (const name of readdirSync(dir)) {
		const path = join(dir, name);
		if (statSync(path).isDirectory()) out.push(...swiftFiles(path));
		else if (name.endsWith(".swift")) out.push(path);
	}
	return out;
}

const files = ["Sources", "Tests"]
	.flatMap((root) => swiftFiles(join(macos, root)))
	.filter((path) => !excluded.some((pattern) => pattern.test(path)));

describe("overlays carry no code for a macOS below 27", () => {
	test("the scan sees the overlay sources", () => {
		expect(files.length).toBeGreaterThan(300);
	});

	test("no availability check and no compiler gate", () => {
		const hits: string[] = [];
		for (const path of files) {
			readFileSync(path, "utf8")
				.split("\n")
				.forEach((line, index) => {
					if (
						/#available\(|#unavailable\(|@available\(macOS|#if compiler\(/.test(
							line,
						)
					) {
						hits.push(`${relative(macos, path)}:${index + 1}: ${line.trim()}`);
					}
				});
		}
		expect(hits).toEqual([]);
	});

	test("the activation helper has no legacy branch", () => {
		const helper = readFileSync(
			join(macos, "Sources/Helpers/NSApplicationActivationCompat.swift"),
			"utf8",
		);
		expect(helper).not.toContain("ignoringOtherApps");
	});

	test("only the Dictation files still call the activation helper", () => {
		const callers = files.filter(
			(path) =>
				!path.endsWith("NSApplicationActivationCompat.swift") &&
				readFileSync(path, "utf8").includes("yenActivateCompat"),
		);
		expect(callers.map((path) => relative(macos, path))).toEqual([]);
	});
});
