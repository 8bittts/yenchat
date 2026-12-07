import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
	type BundledComponent,
	type ComponentManifest,
	engineResourceRoots,
	foreignAttribution,
	provenanceLines,
	resourceNoticeIssues,
	thirdPartyResourceFiles,
} from "../scripts/lib/third-party-components";

// The engine build copies its shell-integration folder into the bundle unchanged. A file
// there can be another project's code: bash-preexec.sh names its project and author and
// states no license, so YEN.app must carry that project's license in
// ThirdPartyComponents.txt, pinned to the file's digest. These fixtures prove the check
// finds such a file, accepts a pinned entry, and fails when the file changes.

const repoRoot = process.cwd();
const generator = join(repoRoot, "scripts/gen-third-party-notices.ts");

const RESOURCE_BUILD = `pub fn add() void {
    // Shell-integration
    {
        const install_step = b.addInstallDirectory(.{
            .source_dir = b.path("src/shell-integration"),
            .install_dir = .{ .custom = "share" },
            .install_subdir = b.pathJoin(&.{ "yen", "shell-integration" }),
            .exclude_extensions = &.{".md"},
        });
        try steps.append(b.allocator, &install_step.step);
    }
    {
        const headers = b.addInstallDirectory(.{
            .source_dir = b.path("include/yen"),
            .install_dir = .header,
            .install_subdir = "yen",
        });
    }
}
`;

const FOREIGN_SCRIPT = `# helper.sh -- a helper another project wrote.
# https://github.com/someone/helper
#
# Author: Some One
#
echo helper
`;

const ENGINE_SCRIPT = `# The engine's own integration script.
# https://github.com/ghostty-org/ghostty
echo engine
`;

const GPL_SCRIPT = `# Based on a copy of Kitty's zsh integration. Kitty is
# distributed under GPLv3, so this file is also distributed under GPLv3.
# it under the terms of the GNU General Public License as published by
echo gpl
`;

function withTempDir(run: (dir: string) => void): void {
	const dir = mkdtempSync(join(tmpdir(), "yen-resource-notices-"));
	try {
		run(dir);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

function write(path: string, contents: string): void {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, contents, "utf8");
}

function engine(root: string, path: string): string {
	return join(root, "yen-terminal/ghostty", path);
}

function digest(text: string): string {
	return createHash("sha256").update(text).digest("hex");
}

function fixtureEngine(root: string): void {
	write(engine(root, "src/build/YENResources.zig"), RESOURCE_BUILD);
	write(engine(root, "src/shell-integration/bash/helper.sh"), FOREIGN_SCRIPT);
	write(engine(root, "src/shell-integration/bash/engine.bash"), ENGINE_SCRIPT);
	write(engine(root, "src/shell-integration/zsh/.zshenv"), GPL_SCRIPT);
	// Excluded by the build: an .md file is never installed.
	write(engine(root, "src/shell-integration/README.md"), FOREIGN_SCRIPT);
	write(engine(root, "include/yen/vt.h"), FOREIGN_SCRIPT);
}

function helperEntry(sha256: string): BundledComponent {
	return {
		key: "helper",
		name: "helper",
		license: "MIT",
		home: "https://github.com/someone/helper",
		source: {
			resource: "src/shell-integration/bash/helper.sh",
			sha256,
			version: "1.0.0",
			licenseUrl: "https://example.invalid/LICENSE",
		},
		files: [],
	};
}

function manifestWith(...bundled: BundledComponent[]): ComponentManifest {
	return { bundled, coveredBy: {}, excluded: {} };
}

describe("finding third-party files in the engine's resource tree", () => {
	test("the roots come from the engine build's share/ installs and map to the bundle", () =>
		withTempDir((root) => {
			fixtureEngine(root);
			expect(engineResourceRoots(root)).toEqual([
				{
					source: "src/shell-integration",
					bundle: "Contents/Resources/yen/shell-integration",
					excludeExtensions: [".md"],
				},
			]);
		}));

	test("a header that names another project is third-party; the engine's own is not", () => {
		expect(foreignAttribution(FOREIGN_SCRIPT)).toEqual([
			"# https://github.com/someone/helper",
			"# Author: Some One",
		]);
		expect(foreignAttribution(ENGINE_SCRIPT)).toEqual([]);
		expect(
			foreignAttribution("# Copyright (c) 2024 Mitchell Hashimoto\necho\n"),
		).toEqual([]);
		// A name in code, not in a comment, is not an attribution.
		expect(
			foreignAttribution('url="https://github.com/someone/helper"\n'),
		).toEqual([]);
	});

	test("a line that names another author stays third-party when it also names the engine", () => {
		for (const line of [
			"# Copyright (c) 2020 Jane Doe; adapted for Ghostty",
			"# Based on helper.sh by Jane Doe, changed for YEN",
			"# Copyright (c) Mitchell Hashimoto, based on work by Jane Doe",
			// The names follow on later lines.
			"# Authors:",
		]) {
			expect(foreignAttribution(`${line}\necho\n`)).toEqual([line]);
		}
		// The engine named as the author or the origin is not an attribution.
		for (const line of [
			"# Author: The Ghostty Authors",
			"# Based on Ghostty's bash integration",
			"# Copyright (c) 2023-2025 Mitchell Hashimoto",
		]) {
			expect(foreignAttribution(`${line}\necho\n`)).toEqual([]);
		}
	});

	test("the scan reports each attributed file with its bundle path, digest and license statement", () =>
		withTempDir((root) => {
			fixtureEngine(root);
			const found = thirdPartyResourceFiles(root).map((file) => ({
				path: file.path,
				bundlePath: file.bundlePath,
				sha256: file.sha256,
				statesLicense: file.statesLicense,
			}));
			expect(found).toEqual([
				{
					path: "src/shell-integration/bash/helper.sh",
					bundlePath: "Contents/Resources/yen/shell-integration/bash/helper.sh",
					sha256: digest(FOREIGN_SCRIPT),
					statesLicense: false,
				},
				{
					path: "src/shell-integration/zsh/.zshenv",
					bundlePath: "Contents/Resources/yen/shell-integration/zsh/.zshenv",
					sha256: digest(GPL_SCRIPT),
					statesLicense: true,
				},
			]);
		}));
});

describe("the resource notice check", () => {
	test("a third-party file that states no license needs a notice entry", () =>
		withTempDir((root) => {
			fixtureEngine(root);
			expect(resourceNoticeIssues(root, manifestWith())).toEqual([
				"Contents/Resources/yen/shell-integration/bash/helper.sh: third-party file (# https://github.com/someone/helper) states no license and has no notice entry",
			]);
			expect(
				resourceNoticeIssues(
					root,
					manifestWith(helperEntry(digest(FOREIGN_SCRIPT))),
				),
			).toEqual([]);
		}));

	test("the check fails when the file drifts from its pinned digest", () =>
		withTempDir((root) => {
			fixtureEngine(root);
			const manifest = manifestWith(helperEntry(digest(FOREIGN_SCRIPT)));
			const changed = `${FOREIGN_SCRIPT}echo changed\n`;
			write(engine(root, "src/shell-integration/bash/helper.sh"), changed);
			expect(resourceNoticeIssues(root, manifest)).toEqual([
				`helper: src/shell-integration/bash/helper.sh changed (sha256 ${digest(changed)}, notice pinned ${digest(FOREIGN_SCRIPT)}); check its license and version, then update the pin`,
			]);
		}));

	test("the check fails when a pinned file is gone or has no pin", () =>
		withTempDir((root) => {
			fixtureEngine(root);
			const entry = helperEntry(digest(FOREIGN_SCRIPT));
			const { sha256: _pin, ...source } = entry.source;
			const unpinned: BundledComponent = { ...entry, source };
			expect(resourceNoticeIssues(root, manifestWith(unpinned))).toEqual([
				"helper: src/shell-integration/bash/helper.sh has no pinned SHA-256",
			]);
			rmSync(engine(root, "src/shell-integration/bash/helper.sh"));
			expect(resourceNoticeIssues(root, manifestWith(entry))).toEqual([
				"helper: src/shell-integration/bash/helper.sh is missing from the engine tree",
			]);
		}));

	test("the check fails closed when the engine build installs no resource folder", () =>
		withTempDir((root) => {
			fixtureEngine(root);
			write(
				engine(root, "src/build/YENResources.zig"),
				"pub fn add() void {}\n",
			);
			expect(resourceNoticeIssues(root, manifestWith())).toEqual([
				"src/build/YENResources.zig installs no source folder into share/; the resource notice check scanned nothing",
			]);
		}));

	test("the notice section names the bundle path and the pinned digest", () =>
		withTempDir((root) => {
			fixtureEngine(root);
			expect(
				provenanceLines(root, helperEntry(digest(FOREIGN_SCRIPT))),
			).toEqual([
				"helper",
				"License: MIT",
				"Project: https://github.com/someone/helper",
				"Version: 1.0.0",
				"File: Contents/Resources/yen/shell-integration/bash/helper.sh",
				`SHA-256: ${digest(FOREIGN_SCRIPT)}`,
			]);
		}));
});

describe("the notice generator", () => {
	test("refuses to write when a third-party resource file has no notice entry", () =>
		withTempDir((root) => {
			fixtureEngine(root);
			write(
				join(root, "yen-terminal/customizations/third-party-components.json"),
				JSON.stringify(manifestWith()),
			);
			const result = spawnSync("bun", [generator], {
				cwd: root,
				encoding: "utf8",
				env: { PATH: process.env.PATH ?? "", NODE_ENV: "test" },
			});
			expect(result.status).toBe(1);
			expect(result.stderr).toContain(
				"bash/helper.sh: third-party file (# https://github.com/someone/helper) states no license and has no notice entry",
			);
			expect(
				existsSync(
					join(
						root,
						"yen-terminal/customizations/notices/ThirdPartyComponents.txt",
					),
				),
			).toBe(false);
		}));
});
