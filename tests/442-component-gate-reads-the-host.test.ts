import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	cpSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// Gate 03 runs before the build. Its checks must name what the host build
// reads: the host project, the engine declarations, and the shell files that
// build and bundle the app.

const repoRoot = join(import.meta.dir, "..");
const GATE = "scripts/03-verify-components.sh";
const gate = readFileSync(join(repoRoot, GATE), "utf8");

let root = "";
beforeAll(() => {
	root = mkdtempSync(join(tmpdir(), "yen-components-"));
	for (const path of [
		"scripts/lib",
		"scripts/rebuild/lib/tracked-bundle.sh",
		"yen-app/YEN.xcodeproj",
		"yen-app/engine.json",
		"yen-app/engine-share.json",
		"yen-app/inherited/macos/YEN-Info.plist",
		"yen-app/inherited/macos/YEN.entitlements",
		"yen-cli",
		"yen-terminal/customizations",
		"yen-terminal/apply-overlays.sh",
	]) {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		cpSync(join(repoRoot, path), join(root, path), { recursive: true });
	}
	mkdirSync(join(root, "yen-terminal/ghostty"), { recursive: true });
	writeFileSync(join(root, "yen-terminal/ghostty/build.zig"), "x\n");
	mkdirSync(join(root, "bin"));
	writeFileSync(join(root, "bin/zig"), "#!/bin/bash\n");
	chmodSync(join(root, "bin/zig"), 0o755);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** Run the checks of the gate between 2 of its headings, and print each failure. */
function check(first: string, next: string): { fails: string[]; out: string } {
	const from = gate.indexOf(`# ${first}`);
	const to = gate.indexOf(`# ${next}`, from);
	expect([from > 0, to > from]).toEqual([true, true]);
	const sources = gate.match(/^source "\$REPO_ROOT\/scripts\/lib\/.*$/gm) ?? [];
	const r = spawnSync(
		"/bin/bash",
		[
			"-c",
			[
				"set -euo pipefail",
				'REPO_ROOT="$1"; cd "$REPO_ROOT"; SHELL_SCANNED=0; WRAPPERS_SCANNED=0',
				...sources,
				'fail() { echo "ISSUE: $1"; }',
				'gate_unit_ran() { echo "RAN|$1|$2"; }',
				"check_bash_syntax() { :; }",
				gate.slice(from, to),
			].join("\n"),
			"gate",
			root,
		],
		{
			encoding: "utf8",
			env: {
				NODE_ENV: "test",
				HOME: root,
				PATH: `${join(root, "bin")}:/usr/bin:/bin`,
			},
		},
	);
	const out = `${r.stdout}${r.stderr}`;
	expect(r.status, out).toBe(0);
	return {
		fails: out.split("\n").filter((l) => l.startsWith("ISSUE: ")),
		out,
	};
}

function without<T>(path: string, run: () => T): T {
	const at = join(root, path);
	renameSync(at, `${at}.away`);
	try {
		return run();
	} finally {
		renameSync(`${at}.away`, at);
	}
}

const terminal = () => check("Check 4:", "Check 5:");
const shell = () => check("Check 1:", "Check 2:");

describe("terminal prerequisites", () => {
	test("pass with the host's inputs and count them", () => {
		const r = terminal();
		expect(r.fails).toEqual([]);
		expect(r.out).toMatch(/^RAN\|terminal-prereqs\|.*host_inputs=3/m);
	});

	for (const [path, issue] of [
		["yen-app/YEN.xcodeproj/project.pbxproj", "YEN.xcodeproj is missing"],
		["yen-app/engine.json", "yen-app/engine.json is missing"],
		["yen-app/engine-share.json", "yen-app/engine-share.json is missing"],
	] as const)
		test(`fail without ${path}`, () => {
			const r = without(path, terminal);
			expect(r.fails.join("\n")).toContain(issue);
		});
});

describe("shell compatibility", () => {
	const HOST_SHELL = [
		"scripts/lib/host-app.sh",
		"scripts/rebuild/lib/tracked-bundle.sh",
	];

	test("passes on the shell files that build and bundle the host", () => {
		expect(shell().fails).toEqual([]);
	});

	for (const path of HOST_SHELL) {
		test(`fails without ${path}`, () => {
			expect(without(path, shell).fails.join("\n")).toContain(
				`Missing script for the Bash 3.2 scan: ${path}`,
			);
		});

		test(`fails on Bash 4 syntax in ${path}`, () => {
			const at = join(root, path);
			const before = readFileSync(at, "utf8");
			writeFileSync(at, `${before}\nmapfile -t lines\n`);
			try {
				expect(shell().fails.join("\n")).toContain(
					`Bash 4.0+ syntax in ${path}`,
				);
			} finally {
				writeFileSync(at, before);
			}
		});
	}
});

describe("the native component slice", () => {
	const slice = readFileSync(
		join(repoRoot, "scripts/lib/component-xcode-regression.sh"),
		"utf8",
	);

	test("tests the host project, never the generated one", () => {
		expect(slice).not.toContain("ghostty/macos/YEN.xcodeproj");
		expect(slice).toContain('-project "$YEN_HOST_PROJECT"');
	});

	test("a change to the host sources or its project runs it", () => {
		const relevant = (path: string) =>
			spawnSync(
				"/bin/bash",
				[
					"-c",
					'source "$1/scripts/lib/native-component-paths.sh"; is_component_xcode_relevant_path "$2"',
					"paths",
					repoRoot,
					path,
				],
				{ encoding: "utf8" },
			).status === 0;
		for (const path of [
			"yen-app/YEN.xcodeproj/project.pbxproj",
			"yen-app/inherited/macos/Sources/YEN/Ghostty.App.swift",
			"yen-app/engine.json",
			"scripts/lib/host-app.sh",
			"yen-terminal/overlays/macos/Sources/App/AppDelegate.swift",
		])
			expect([path, relevant(path)]).toEqual([path, true]);
		expect(relevant("app/page.tsx")).toBe(false);
	});
});
