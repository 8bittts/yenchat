import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// YEN 2.000 requires macOS 27 and builds only with a macOS 27 SDK, for macOS
// only. An availability test for an earlier system, a gate for an older
// compiler or a platform test therefore has a branch that can never run, in the
// tracked host and in the overlays.

const repoRoot = process.cwd();
const read = (rel: string) => readFileSync(join(repoRoot, rel), "utf8");
const HOST = "yen-app/inherited/macos";
const OVERLAYS = "yen-terminal/overlays/macos";
const PBXPROJ = "yen-app/YEN.xcodeproj/project.pbxproj";

function swiftUnder(rel: string): string[] {
	return readdirSync(join(repoRoot, rel), {
		recursive: true,
		withFileTypes: true,
	})
		.filter((entry) => entry.isFile() && entry.name.endsWith(".swift"))
		.map((entry) =>
			join(entry.parentPath, entry.name).slice(repoRoot.length + 1),
		)
		.sort();
}

const host = swiftUnder(HOST);
const overlays = swiftUnder(OVERLAYS);

function linesMatching(files: string[], gate: RegExp): string[] {
	return files.flatMap((rel) =>
		read(rel)
			.split("\n")
			.flatMap((line, index) =>
				gate.test(line) ? [`${rel}:${index + 1}: ${line.trim()}`] : [],
			),
	);
}

describe("the app sources hold no branch that cannot run", () => {
	test("the scan sees both source trees and every build targets macOS 27", () => {
		expect(host.length).toBeGreaterThan(100);
		expect(overlays.length).toBeGreaterThan(300);
		const targets = [
			...read(PBXPROJ).matchAll(/MACOSX_DEPLOYMENT_TARGET = ([0-9.]+);/g),
		].map((match) => match[1]);
		expect(targets.length).toBeGreaterThan(0);
		expect([...new Set(targets)]).toEqual(["27.0"]);
	});

	test("no availability check, compiler gate or platform test", () => {
		const gate =
			/#available\(|#unavailable\(|@available\(macOS|^\s*#(if|elseif) (compiler|swift)\(|^\s*#(if|elseif)\s.*\bos\(/;
		expect(linesMatching([...host, ...overlays], gate)).toEqual([]);
		// The overlays also import no framework that one macOS release may lack.
		expect(linesMatching(overlays, /#if canImport\(/)).toEqual([]);
	});

	test("the search field keeps Shift+Return for the previous match and its text selection", () => {
		const view = read(`${HOST}/Sources/YEN/Surface View/SurfaceView.swift`);
		expect(view).toContain(".onKeyPress(.return, phases: .down)");
		expect(view).toContain("selection: $searchState.needle.selection");
		expect(view).toContain("TextSelection(range: textSelection)");
	});
});
