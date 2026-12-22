import {
	afterAll,
	beforeAll,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	cpSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

setDefaultTimeout(60_000);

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
		"yen-terminal/prepare-engine.sh",
		...readdirSync(join(repoRoot, "yen-terminal"))
			.filter((name) => name.endsWith("-baseline"))
			.map((name) => `yen-terminal/${name}`),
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
function check(
	first: string,
	next: string,
): { status: number | null; fails: string[]; out: string } {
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
	return {
		status: r.status,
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
		expect([r.status, r.fails]).toEqual([0, []]);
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
	const withLine = (path: string, line: string) => {
		const at = join(root, path);
		const before = readFileSync(at, "utf8");
		writeFileSync(at, `${before}\n${line}\n`);
		try {
			return shell();
		} finally {
			writeFileSync(at, before);
		}
	};

	test("passes on the shell files that build and bundle the host", () => {
		const r = shell();
		expect([r.status, r.fails]).toEqual([0, []]);
	});

	test("fails without the host's bundle script or with Bash 4 syntax in it", () => {
		const path = "scripts/rebuild/lib/tracked-bundle.sh";
		expect(without(path, shell).fails.join("\n")).toContain(
			`Missing script for the Bash 3.2 scan: ${path}`,
		);
		expect(withLine(path, "mapfile -t lines").fails.join("\n")).toContain(
			`Bash 4.0+ syntax in ${path}`,
		);
	});

	test("fails without the host library or with Bash 4 syntax in it", () => {
		// The gate sources this file, so without it the gate stops at once.
		const path = "scripts/lib/host-app.sh";
		expect(without(path, shell).status).not.toBe(0);
		expect(
			withLine(path, "unused() { mapfile -t lines; }").fails.join("\n"),
		).toContain(`Bash 4.0+ syntax in ${path}`);
	});
});

describe("the retired weather feature", () => {
	const pages = [
		"app/docs/docs-client.tsx",
		"app/privacy/page.tsx",
		"app/terms/terms-client.tsx",
		"public/llms.txt",
	];
	const palette =
		"yen-terminal/overlays/macos/Sources/Features/Command Palette/TerminalCommandPaletteTypes.swift";
	beforeAll(() => {
		for (const path of [...pages, palette]) {
			mkdirSync(dirname(join(root, path)), { recursive: true });
			cpSync(join(repoRoot, path), join(root, path));
		}
	});
	const weather = () => check("Check 13:", "Check 14:");

	test("stays off each public page, and the gate fails when it cannot read one", () => {
		expect(weather().fails).toEqual([]);
		for (const path of [...pages, palette]) {
			expect(without(path, weather).fails.join("\n")).toContain(path);
			const at = join(root, path);
			const before = readFileSync(at, "utf8");
			writeFileSync(at, `${before}\nThe weather panel\n`);
			expect(weather().fails.join("\n")).toContain(path);
			writeFileSync(at, before);
		}
	});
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

describe("the Swift source lints", () => {
	const HOST_SOURCES = [
		"yen-terminal/overlays/macos/Sources",
		"yen-app/inherited/macos/Sources",
	];
	const lints = [
		{
			script: "scripts/41-lint-swift-view-modifiers.sh",
			swift:
				"import SwiftUI\nstruct A: View {\n    var body: some View {\n        Circle()\n            .fill(.red)\n            opacity(0.5)\n    }\n}\n",
			issue: "opacity(0.5)",
		},
		{
			script: "scripts/42-lint-overlay-recurrence-gates.sh",
			swift: 'func a() { print("left in") }\n',
			issue: 'unallowlisted non-DEBUG print: FILE | print("left in")',
		},
	];
	let tree = "";

	beforeAll(() => {
		tree = mkdtempSync(join(tmpdir(), "yen-swift-lints-"));
		for (const path of [
			"scripts",
			"yen-terminal/prepare-engine.sh",
			...HOST_SOURCES,
		]) {
			mkdirSync(dirname(join(tree, path)), { recursive: true });
			cpSync(join(repoRoot, path), join(tree, path), { recursive: true });
		}
	});
	afterAll(() => rmSync(tree, { recursive: true, force: true }));

	const lint = (script: string) => {
		const r = spawnSync("/bin/bash", [join(tree, script)], {
			cwd: tree,
			encoding: "utf8",
			timeout: 60_000,
		});
		return { status: r.status, out: `${r.stdout}${r.stderr}` };
	};

	for (const { script, swift, issue } of lints) {
		test(`${script} passes on the sources the host compiles`, () => {
			const r = lint(script);
			expect([r.status, r.out]).toEqual([
				0,
				expect.stringContaining("result=PASS"),
			]);
		}, 70_000);

		for (const sources of HOST_SOURCES) {
			test(`${script} fails on a violation in ${sources}, and without that folder`, () => {
				const file = `${sources}/Helpers/ZLintControl.swift`;
				writeFileSync(join(tree, file), swift);
				const bad = lint(script);
				rmSync(join(tree, file));
				expect(bad.status).toBe(1);
				expect(bad.out).toContain(issue.replace("FILE", file));

				const away = join(tree, "away");
				renameSync(join(tree, sources), away);
				const absent = lint(script);
				mkdirSync(join(tree, sources));
				writeFileSync(join(tree, sources, "One.swift"), "import SwiftUI\n");
				const collapsed = lint(script);
				rmSync(join(tree, sources), { recursive: true });
				renameSync(away, join(tree, sources));
				expect(absent.status).toBe(1);
				expect(absent.out).toContain(sources);
				expect(collapsed.status).toBe(1);
				expect(collapsed.out).toContain("The scan set collapsed");
			}, 200_000);
		}
	}
});
