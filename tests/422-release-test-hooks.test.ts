import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

// The native suite runs only the Debug configuration, so a member that exists
// for a test belongs inside `#if DEBUG`, out of the Release build, and so do the
// two memory benchmarks and their launch hooks.

const repoRoot = process.cwd();
const sources = join(repoRoot, "yen-terminal/overlays/macos/Sources");

function swiftFiles(dir: string): string[] {
	const out: string[] = [];
	for (const name of readdirSync(dir)) {
		const path = join(dir, name);
		if (statSync(path).isDirectory()) out.push(...swiftFiles(path));
		else if (name.endsWith(".swift")) out.push(path);
	}
	return out;
}

/** Each line with whether it compiles only in Debug. */
function debugLines(source: string): { line: string; debug: boolean }[] {
	const stack: boolean[] = [];
	return source.split("\n").map((line) => {
		const trimmed = line.trim();
		if (trimmed.startsWith("#if ")) {
			stack.push(/^#if DEBUG\b/.test(trimmed));
		} else if (trimmed.startsWith("#elseif") || trimmed.startsWith("#else")) {
			if (stack.length > 0) stack[stack.length - 1] = false;
		} else if (trimmed.startsWith("#endif")) {
			stack.pop();
		}
		return { line, debug: stack.some(Boolean) };
	});
}

// Members only tests call, named like product code: each forwards to the code
// the app runs, which the tests check through it.
const testOnly = [
	"travelBuildCount",
	"glowDrawCount",
	"cliPathOverride",
	"hostsSearchDescriptors",
	"terminalCommandInputSteps",
	"transientAnimationDuration",
	"loadThemesAsync",
	"writeWholeWindowBackgroundRuntimeConfig",
	"writeCurrentManagedSurfaceConfig",
	"wholeWindowBackgroundRuntimeConfigContents",
	"currentManagedSurfaceConfigContents",
];

const declaration = new RegExp(
	`\\b(?:func|var|let)\\s+(\\w*ForTesting\\w*|_test\\w*|testing[A-Z]\\w*|test[A-Z]\\w*|${testOnly.join("|")})\\b`,
);

const files = swiftFiles(sources);

describe("test hooks stay out of the Release build", () => {
	test("the scan sees the overlay sources", () => {
		expect(files.length).toBeGreaterThan(150);
	});

	test("every test-named member compiles only in Debug", () => {
		const hits: string[] = [];
		for (const path of files) {
			debugLines(readFileSync(path, "utf8")).forEach(
				({ line, debug }, index) => {
					const match = line.match(declaration);
					if (match && !debug) {
						hits.push(`${relative(sources, path)}:${index + 1}: ${match[1]}`);
					}
				},
			);
		}
		expect(hits).toEqual([]);
	});

	test("the XCTest probe reads the environment only in Debug", () => {
		const delegate = readFileSync(
			join(sources, "App/AppDelegate.swift"),
			"utf8",
		);
		const start = delegate.indexOf("func isRunningUnderXCTest() -> Bool {");
		expect(start).toBeGreaterThanOrEqual(0);
		const body = delegate.slice(start, delegate.indexOf("\n}\n", start));
		const lines = debugLines(body);
		const reads = lines.filter(({ line }) =>
			line.includes("XCTestConfigurationFilePath"),
		);
		expect(reads.length).toBe(1);
		expect(reads.every(({ debug }) => debug)).toBe(true);
		expect(body).toContain("#else\n    false");
	});

	describe("the Settings memory harness", () => {
		// xctrace never runs: a stub writes the result line the app would print.
		const measure = (files: Record<string, string>) => {
			const dir = mkdtempSync(join(tmpdir(), "yen-settings-harness-"));
			const macos = join(dir, "YEN.app/Contents/MacOS");
			mkdirSync(macos, { recursive: true });
			for (const [name, text] of Object.entries(files))
				writeFileSync(join(macos, name), text, { mode: 0o755 });
			writeFileSync(
				join(dir, "xcrun"),
				'#!/bin/bash\nwhile [ "$1" != --target-stdout ]; do shift; done\necho "SETTINGS_MEMORY_BENCHMARK_RESULT footprint_delta=1" > "$2"\n',
				{ mode: 0o755 },
			);
			const r = spawnSync(
				"/bin/bash",
				[
					join(repoRoot, "scripts/manual/27-run-settings-memory-benchmark.sh"),
					"--app",
					join(dir, "YEN.app"),
					"--output-dir",
					join(dir, "out"),
				],
				{ env: { ...process.env, PATH: `${dir}:/usr/bin:/bin` } },
			);
			rmSync(dir, { recursive: true, force: true });
			return { status: r.status, out: r.stdout.toString() };
		};
		const HOOK = "YEN_SETTINGS_MEMORY_BENCHMARK_MODE";

		test("refuses a build without the benchmark", () => {
			const { status, out } = measure({ yen: "release" });
			expect(status).toBe(1);
			expect(out).toContain("has no Settings memory benchmark");
		});

		test.each([
			["in the executable", { yen: HOOK }],
			["in Xcode's debug library", { yen: "stub", "yen.debug.dylib": HOOK }],
		])("measures a Debug build with the benchmark %s", (_, files) => {
			expect(measure(files)).toEqual({
				status: 0,
				out: expect.stringContaining("Settings memory benchmark completed."),
			});
		});
	});

	test("the benchmark source compiles only in Debug", () => {
		for (const name of ["SettingsMemoryBenchmark", "MemoryFixesBenchmark"]) {
			const lines = readFileSync(join(sources, "App", `${name}.swift`), "utf8")
				.trimEnd()
				.split("\n");
			expect(lines[0], name).toBe("#if DEBUG");
			expect(lines.at(-1), name).toBe("#endif");
		}
	});

	test("launch starts every benchmark inside one DEBUG block", () => {
		const delegate = readFileSync(
			join(sources, "App/AppDelegate.swift"),
			"utf8",
		);
		const block = delegate.match(
			/#if DEBUG\n((?:\s+[A-Za-z]+Benchmark\.maybeStart\(\)\n)+)#endif/,
		)?.[1];
		expect(block?.match(/maybeStart\(\)/g)?.length).toBe(2);
		expect(delegate.match(/Benchmark\.maybeStart\(\)/g)?.length).toBe(2);
	});
});
