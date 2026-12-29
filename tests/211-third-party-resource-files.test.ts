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
	foreignAttribution,
	provenanceLines,
	resourceNoticeIssues,
	thirdPartyResourceFiles,
} from "../scripts/lib/third-party-components";
import {
	engineOnDisk,
	SHARE,
	SHARE_FILE,
} from "../scripts/rebuild/lib/tracked-host";

// The app ships the files of yen-app/share unchanged. A file there can be another
// project's code: bash-preexec.sh names its project and author and states no license,
// so YEN.app must carry that project's license in ThirdPartyComponents.txt, pinned to
// the file's digest. These fixtures prove the check finds such a file, accepts a
// pinned entry, and fails when the file changes.

const repoRoot = process.cwd();
const generator = join(repoRoot, "scripts/gen-third-party-notices.ts");

const HELPER = "yen/shell-integration/bash/helper.sh";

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

function shared(root: string, path: string): string {
	return join(root, "yen-app/share", path);
}

function digest(text: string): string {
	return createHash("sha256").update(text).digest("hex");
}

function fixtureShare(root: string): void {
	write(shared(root, HELPER), FOREIGN_SCRIPT);
	write(shared(root, "yen/shell-integration/bash/engine.bash"), ENGINE_SCRIPT);
	write(shared(root, "yen/shell-integration/zsh/.zshenv"), GPL_SCRIPT);
	// The themes have one notice for their archive.
	write(shared(root, "yen/themes/Helper"), FOREIGN_SCRIPT);
}

function helperEntry(sha256: string): BundledComponent {
	return {
		key: "helper",
		name: "helper",
		license: "MIT",
		home: "https://github.com/someone/helper",
		source: {
			resource: HELPER,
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

describe("finding third-party files in the app's resources", () => {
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
			fixtureShare(root);
			const found = thirdPartyResourceFiles(root).map((file) => ({
				path: file.path,
				bundlePath: file.bundlePath,
				sha256: file.sha256,
				statesLicense: file.statesLicense,
			}));
			expect(found).toEqual([
				{
					path: HELPER,
					bundlePath: "Contents/Resources/yen/shell-integration/bash/helper.sh",
					sha256: digest(FOREIGN_SCRIPT),
					statesLicense: false,
				},
				{
					path: "yen/shell-integration/zsh/.zshenv",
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
			fixtureShare(root);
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
			fixtureShare(root);
			const manifest = manifestWith(helperEntry(digest(FOREIGN_SCRIPT)));
			const changed = `${FOREIGN_SCRIPT}echo changed\n`;
			write(shared(root, HELPER), changed);
			expect(resourceNoticeIssues(root, manifest)).toEqual([
				`helper: yen/shell-integration/bash/helper.sh changed (sha256 ${digest(changed)}, notice pinned ${digest(FOREIGN_SCRIPT)}); check its license and version, then update the pin`,
			]);
		}));

	test("the check fails when a pinned file is gone or has no pin", () =>
		withTempDir((root) => {
			fixtureShare(root);
			const entry = helperEntry(digest(FOREIGN_SCRIPT));
			const { sha256: _pin, ...source } = entry.source;
			const unpinned: BundledComponent = { ...entry, source };
			expect(resourceNoticeIssues(root, manifestWith(unpinned))).toEqual([
				"helper: yen/shell-integration/bash/helper.sh has no pinned SHA-256",
			]);
			rmSync(shared(root, HELPER));
			expect(resourceNoticeIssues(root, manifestWith(entry))).toEqual([
				"helper: yen/shell-integration/bash/helper.sh is missing from yen-app/share",
			]);
		}));

	test("the check fails closed without the resource folder", () =>
		withTempDir((root) => {
			expect(() => resourceNoticeIssues(root, manifestWith())).toThrow(
				"yen-app/share",
			);
		}));

	test("the notice section names the bundle path and the pinned digest", () =>
		withTempDir((root) => {
			fixtureShare(root);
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
			fixtureShare(root);
			write(
				join(root, "yen-terminal/customizations/third-party-components.json"),
				JSON.stringify(manifestWith()),
			);
			write(join(root, SHARE_FILE), JSON.stringify(engineOnDisk(root, SHARE)));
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
			rmSync(shared(root, HELPER));
			const unmade = spawnSync("bun", [generator], {
				cwd: root,
				encoding: "utf8",
				env: { PATH: process.env.PATH ?? "", NODE_ENV: "test" },
			});
			expect(unmade.status).toBe(1);
			expect(unmade.stderr).toContain(HELPER);
		}));
});
