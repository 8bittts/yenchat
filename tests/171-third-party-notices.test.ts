import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	engineDependencyKeys,
	NOTICE_PATH,
	provenanceLines,
	readManifest,
	resourceNoticeIssues,
	thirdPartyResourceFiles,
} from "../scripts/lib/third-party-components";
import { provideShare } from "../scripts/rebuild/lib/app-share";
import { requireGeneratedPath } from "../scripts/rebuild/lib/generated-tree";
import { addOwnExecutables } from "./fixtures/own-executables";

// Each case starts shells or tools, which are slow on a busy Mac.
setDefaultTimeout(60_000);

// MIT and Apache-2.0 require their notice in every copy of the software, so
// YEN.app carries one notice per bundled third-party component. The vendor
// baselines are the list of components. The fingerprint gate rejects the
// upstream engine's name in a bundle path, so the engine's notice has a
// neutral file name while its text names the copyright holder.

const repoRoot = process.cwd();
const noticesLib = join(repoRoot, "scripts/lib/third-party-notices.sh");
const noticesDir = join(repoRoot, "yen-terminal/customizations/notices");
const scannerScript = join(
	repoRoot,
	"scripts/13-scan-artifact-fingerprints.sh",
);
const ENGINE_NOTICE = "TerminalEngine.txt";

function runNoticesFunction(name: string, args: string[]) {
	const result = spawnSync(
		"bash",
		["-c", 'source "$1"; shift; "$@"', "bash", noticesLib, name, ...args],
		{ encoding: "utf8" },
	);
	return {
		status: result.status,
		lines: `${result.stdout}${result.stderr}`
			.split("\n")
			.filter((line) => line.length > 0),
	};
}

function withTempDir(run: (dir: string) => void): void {
	const dir = mkdtempSync(join(tmpdir(), "yen-notices-test-"));
	try {
		run(dir);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

function write(path: string, contents: string): void {
	mkdirSync(join(path, ".."), { recursive: true });
	writeFileSync(path, contents, "utf8");
}

function vendoredComponents(): string[] {
	return readdirSync(join(repoRoot, "yen-terminal"))
		.map((name) => /^\.(.+)-baseline$/.exec(name)?.[1])
		.filter((name): name is string => name !== undefined)
		.sort();
}

function noticeNameFor(component: string): string {
	return ["ghostty", "vt"].includes(component)
		? ENGINE_NOTICE
		: `${component}.txt`;
}

describe("third-party notices in the repository", () => {
	test("every vendored component has a notice that grants a license and names a copyright holder", () => {
		const components = vendoredComponents();
		// Floor against a short listing: the engine, yazi and zmx.
		expect(components.length).toBeGreaterThanOrEqual(3);
		expect(components).toContain("ghostty");

		const problems: string[] = [];
		for (const component of components) {
			const path = join(noticesDir, noticeNameFor(component));
			if (!existsSync(path)) {
				problems.push(`${component}: no notice`);
				continue;
			}
			const text = readFileSync(path, "utf8");
			if (!/Permission is hereby granted|Apache License/.test(text)) {
				problems.push(`${component}: no license grant`);
			}
			if (!/copyright/i.test(text)) {
				problems.push(`${component}: no copyright line`);
			}
		}
		expect(problems).toEqual([]);

		const sourceCheck = runNoticesFunction(
			"third_party_notices_source_issues",
			[repoRoot],
		);
		expect(sourceCheck).toEqual({ status: 0, lines: [] });
	});

	test("the engine notice carries the upstream copyright line under a neutral file name", () => {
		const text = readFileSync(join(noticesDir, ENGINE_NOTICE), "utf8");
		expect(text).toContain(
			"Copyright (c) 2024 Mitchell Hashimoto, Ghostty contributors",
		);
		expect(text).toContain(
			"The above copyright notice and this permission notice shall be included in all",
		);

		const notices = readdirSync(noticesDir);
		expect(notices.length).toBeGreaterThan(0);
		expect(notices.filter((name) => /ghostty/i.test(name))).toEqual([]);
	});
});

// The engine compiles libraries and fonts into YEN.app that have no vendor baseline, and
// YEN ships Sparkle. Their licenses live in one generated notice; regenerate it with
// `bun scripts/gen-third-party-notices.ts` when these tests fail after a vendor update.
/** Whether the engine tree, whose dependencies the notice must name, is there. */
const engineTree = (check: string) =>
	requireGeneratedPath(
		join(repoRoot, "yen-terminal/ghostty/build.zig.zon"),
		check,
		"run scripts/10-update-ghostty.sh",
	);

describe("engine and framework components", () => {
	const manifest = readManifest(repoRoot);
	const bundledKeys = manifest.bundled.map((component) => component.key);

	test("every engine dependency is shipped with a notice, covered by one, or excluded", () => {
		if (!engineTree("the engine's notice list")) return;
		const listed = new Set([
			...bundledKeys,
			...Object.keys(manifest.coveredBy),
			...Object.keys(manifest.excluded),
		]);
		const engineKeys = engineDependencyKeys(repoRoot);
		// Floor against a short listing: the engine pins well over twenty packages.
		expect(engineKeys.size).toBeGreaterThan(30);
		expect([...engineKeys].filter((key) => !listed.has(key))).toEqual([]);

		const resourceKeys = new Set(
			manifest.bundled
				.filter((component) => component.source.resource)
				.map((component) => component.key),
		);
		const notEngine = [...listed].filter(
			(key) =>
				key !== "sparkle" && !resourceKeys.has(key) && !engineKeys.has(key),
		);
		expect(notEngine).toEqual([]);
		for (const target of Object.values(manifest.coveredBy)) {
			expect(bundledKeys).toContain(target);
		}
	});

	test("the notice carries every shipped component at its current pin", () => {
		if (!engineTree("the notice's engine pins")) return;
		const text = readFileSync(join(repoRoot, NOTICE_PATH), "utf8");
		const stale = manifest.bundled.filter(
			(component) =>
				!text.includes(provenanceLines(repoRoot, component).join("\n")),
		);
		expect(stale.map((component) => component.key)).toEqual([]);
		// Licenses whose terms ask for this exact text in a binary release.
		const required = [
			"Portions of this software are copyright (c) The FreeType Project",
			"GNU LESSER GENERAL PUBLIC LICENSE",
			"SIL OPEN FONT LICENSE Version 1.1",
			"Mozilla Public License Version 2.0",
		];
		expect(required.filter((line) => !text.includes(line))).toEqual([]);
	});

	// tests/211-third-party-resource-files.test.ts proves how the scan finds these files.
	test("every third-party file in the app's resources has a license, pinned to its digest", async () => {
		await provideShare();
		const found = thirdPartyResourceFiles(repoRoot);
		// Floor against a scan that reads nothing: bash-preexec.sh names its own project.
		expect(found.map((file) => file.path)).toContain(
			"yen/shell-integration/bash/bash-preexec.sh",
		);
		expect(resourceNoticeIssues(repoRoot, manifest)).toEqual([]);

		// The license bash-preexec 0.7.0 publishes in its LICENSE.md.
		const text = readFileSync(join(repoRoot, NOTICE_PATH), "utf8");
		expect(text).toContain(
			"Copyright (c) 2017 Ryan Caloras and contributors (see https://github.com/rcaloras/bash-preexec)",
		);
	});
});

describe("third-party notice gates", () => {
	test("the source check names a vendored component that has no notice", () =>
		withTempDir((root) => {
			write(join(root, "yen-terminal/.bat-baseline"), "upstream_version=1\n");
			write(
				join(root, "yen-terminal/.ghostty-baseline"),
				"upstream_version=1\n",
			);
			write(
				join(root, "yen-terminal/customizations/notices/bat.txt"),
				"MIT License\n",
			);

			const missingEngine = runNoticesFunction(
				"third_party_notices_source_issues",
				[root],
			);
			expect(missingEngine.status).toBe(1);
			expect(missingEngine.lines).toEqual([
				`license notice missing for a vendored component: yen-terminal/customizations/notices/${ENGINE_NOTICE}`,
			]);

			// An empty notice is a missing notice.
			write(
				join(root, "yen-terminal/customizations/notices", ENGINE_NOTICE),
				"",
			);
			expect(
				runNoticesFunction("third_party_notices_source_issues", [root]).status,
			).toBe(1);

			write(
				join(root, "yen-terminal/customizations/notices", ENGINE_NOTICE),
				"MIT License\n",
			);
			expect(
				runNoticesFunction("third_party_notices_source_issues", [root]),
			).toEqual({ status: 0, lines: [] });
		}));

	test("the source check fails closed when it finds no vendor baselines", () =>
		withTempDir((root) => {
			mkdirSync(join(root, "yen-terminal"), { recursive: true });
			const result = runNoticesFunction("third_party_notices_source_issues", [
				root,
			]);
			expect(result.status).toBe(1);
			expect(result.lines.join("\n")).toContain("found no vendor baselines");
		}));

	test("the bundle check requires every tracked notice in the app, byte for byte", () =>
		withTempDir((root) => {
			const tracked = join(root, "yen-terminal/customizations/notices");
			const bundled = join(root, "YEN.app/Contents/Resources/Notices");
			write(join(tracked, "bat.txt"), "MIT License\nbat\n");
			write(join(tracked, ENGINE_NOTICE), "MIT License\nengine\n");
			const check = () =>
				runNoticesFunction("third_party_notices_bundle_issues", [
					root,
					join(root, "YEN.app"),
				]);

			const noFolder = check();
			expect(noFolder.status).toBe(1);
			expect(noFolder.lines.toSorted()).toEqual([
				`license notice not bundled: Contents/Resources/Notices/${ENGINE_NOTICE}`,
				"license notice not bundled: Contents/Resources/Notices/bat.txt",
			]);

			write(join(bundled, "bat.txt"), "MIT License\nbat\n");
			write(join(bundled, ENGINE_NOTICE), "MIT License\n");
			const altered = check();
			expect(altered.status).toBe(1);
			expect(altered.lines).toEqual([
				`bundled license notice differs from its source: Contents/Resources/Notices/${ENGINE_NOTICE}`,
			]);

			write(join(bundled, ENGINE_NOTICE), "MIT License\nengine\n");
			expect(check()).toEqual({ status: 0, lines: [] });
		}));

	test("the bundle check fails closed when no notice is tracked", () =>
		withTempDir((root) => {
			mkdirSync(join(root, "yen-terminal/customizations/notices"), {
				recursive: true,
			});
			mkdirSync(join(root, "YEN.app/Contents/Resources/Notices"), {
				recursive: true,
			});
			const result = runNoticesFunction("third_party_notices_bundle_issues", [
				root,
				join(root, "YEN.app"),
			]);
			expect(result.status).toBe(1);
			expect(result.lines.join("\n")).toContain("found no tracked notices");
		}));

	test("both release gates run the notice checks", () => {
		const preBuild = readFileSync(
			join(repoRoot, "scripts/03-verify-components.sh"),
			"utf8",
		);
		expect(preBuild).toContain(
			'source "$REPO_ROOT/scripts/lib/third-party-notices.sh"',
		);
		expect(preBuild).toContain(
			'third_party_notices_source_issues "$REPO_ROOT"',
		);

		const postBuild = readFileSync(
			join(repoRoot, "scripts/05-detect-failures.sh"),
			"utf8",
		);
		expect(postBuild).toContain(
			'source "$REPO_ROOT/scripts/lib/third-party-notices.sh"',
		);
		expect(postBuild).toContain(
			'third_party_notices_bundle_issues "$REPO_ROOT" "$BUILT_APP"',
		);
	});
});

describe("third-party notices and the fingerprint gate", () => {
	function scan(appPath: string) {
		const result = spawnSync(
			"bash",
			[
				scannerScript,
				"--app",
				appPath,
				"--gate-mode",
				"enforce",
				"--skip-codesig",
			],
			{ cwd: repoRoot, encoding: "utf8" },
		);
		return { status: result.status, stdout: result.stdout };
	}

	function appWithNotices(root: string): string {
		const appPath = join(root, "YEN.app");
		addOwnExecutables(appPath, "launcher fixture");
		cpSync(noticesDir, join(appPath, "Contents/Resources/Notices"), {
			recursive: true,
		});
		return appPath;
	}

	test("a bundle that carries the tracked notices passes the scan", () =>
		withTempDir((root) => {
			const appPath = appWithNotices(root);
			expect(
				existsSync(join(appPath, "Contents/Resources/Notices", ENGINE_NOTICE)),
			).toBe(true);

			const result = scan(appPath);
			expect(result.stdout).toContain("remaining=0");
			expect(result.status).toBe(0);
		}));

	test("a notice file named after the upstream engine still fails the scan", () =>
		withTempDir((root) => {
			const appPath = appWithNotices(root);
			write(
				join(appPath, "Contents/Resources/Notices/Ghostty.txt"),
				"MIT License\n",
			);

			const result = scan(appPath);
			expect(result.status).toBe(2);
			expect(result.stdout).toContain("path:ghostty|");
			expect(result.stdout).toContain("Notices/Ghostty.txt");
		}));
});
