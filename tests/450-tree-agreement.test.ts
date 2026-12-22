import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Sentences of the owner docs, and the package scripts, name things in the
// tree. Each test reads the tracked source that proves one, so a change to
// the source fails here until the sentence follows.

const root = process.cwd();
const committed = (path: string) => readFileSync(join(root, path), "utf8");

describe("package scripts", () => {
	test("no package.json script runs a file that is not in the tree", () => {
		const pkg = JSON.parse(
			readFileSync(join(root, "package.json"), "utf8"),
		) as {
			scripts: Record<string, string>;
		};
		const missing: string[] = [];
		for (const [name, command] of Object.entries(pkg.scripts))
			for (const m of command.matchAll(
				/(?:^|[\s=])((?:\.\/)?(?:scripts|tests)\/[^\s;&|"']+)/g,
			)) {
				const path = (m[1] ?? "").replace(/^\.\//, "");
				if (!existsSync(join(root, path))) missing.push(`${name}: ${path}`);
			}
		expect(missing).toEqual([]);
	});
});

describe("owner docs agree with the tracked sources they describe", () => {
	// Number words up to the current count; a longer list fails below until
	// its word is added, so the check never passes on a missing word.
	const WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven"];
	const indent = (line: string) => line.length - line.trimStart().length;

	test("the patch sentences name the vacuous marker while the patch plan holds it", () => {
		// The marker is a line the unpatched target already holds in other
		// getters, so the already-applied check passes without the patch. The
		// docs name the exception while the plan keeps that marker, and drop it
		// when the plan changes.
		const VACUOUS =
			"guard yen_config_get(config, &v, key, UInt(key.lengthOfBytes(using: .utf8))) else {";
		const plan = JSON.parse(
			committed("scripts/lib/overlay-patch-plan.json"),
		) as Record<string, { arguments?: string[] }>;
		const args = plan["undo-timeout-default-preservation"]?.arguments ?? [];
		const at = args.indexOf("--marker");
		const vacuous = at >= 0 && args[at + 1] === VACUOUS;
		for (const doc of ["_docs/01-architecture.md", "_docs/04-security.md"]) {
			const names = committed(doc).includes(
				"`BDF-release.vacuous-patch-marker`",
			);
			expect(names, `${doc} names the exception`).toBe(vacuous);
		}
	});

	test("the Quick Terminal menu matches the main menu source", () => {
		const lines = committed(
			"yen-terminal/overlays/macos/Sources/App/MainMenu.xib",
		).split("\n");
		const item = lines.findIndex((l) =>
			l.includes('<menuItem title="Quick Terminal'),
		);
		expect(item).toBeGreaterThan(0);
		// The enclosing menu is the nearest earlier submenu with a smaller indent.
		let menu = "";
		for (let i = item - 1; i >= 0 && menu === ""; i -= 1) {
			const open = /<menu key="submenu" title="([^"]+)"/.exec(lines[i] ?? "");
			if (open && indent(lines[i] ?? "") < indent(lines[item] ?? ""))
				menu = open[1] ?? "";
		}
		expect(menu.length).toBeGreaterThan(0);
		expect(committed("_docs/13-desktop-features.md")).toContain(
			`**Quick Terminal** (\`Ctrl + Backtick\` while YEN is active, shown in the ${menu} menu).`,
		);
	});

	test("the native helpers row names every folder a helper compiles from", () => {
		// Each helper's build.sh runs the shared build script, which also
		// compiles one shared source from its own folder.
		const helpers = readdirSync(root).filter((name) => {
			const build = join(root, name, "build.sh");
			return (
				name.startsWith("yen-") &&
				existsSync(build) &&
				readFileSync(build, "utf8").includes("scripts/lib/build-thumb.sh")
			);
		});
		const shared = /SHARED_SRC="\.\.\/([^/"]+)\//.exec(
			committed("scripts/lib/build-thumb.sh"),
		)?.[1];
		expect(helpers.length).toBeGreaterThan(0);
		expect(shared, "the shared source folder").toBeDefined();
		const line = committed("_docs/01-architecture.md")
			.split("\n")
			.find((l) => l.startsWith("| Native helpers |"));
		for (const folder of [...helpers, String(shared)])
			expect(line, folder).toContain(`\`${folder}/\``);
	});

	test("the disabled UI test count matches the rename step", () => {
		const cases = (
			committed("scripts/lib/overlay-phases/02-renames.sh").match(
				/^\s+"Ghostty[A-Za-z]+\.swift:test[A-Za-z]+"/gm,
			) ?? []
		).length;
		expect(cases).toBeGreaterThan(0);
		expect(WORDS[cases], `a number word for ${cases}`).toBeDefined();
		expect(committed("_docs/09-quality.md")).toContain(
			`renames ${WORDS[cases]} harness-measuring cases`,
		);
	});

	test("the finalize phase count matches the phase list", () => {
		const list = /FINALIZE_BUILD_PHASES=\(([^)]*)\)/.exec(
			committed("yen-terminal/customizations/finalize-build.sh"),
		)?.[1];
		const count = (list?.match(/"[^"]+\.sh"/g) ?? []).length;
		expect(count).toBeGreaterThan(0);
		expect(WORDS[count], `a number word for ${count}`).toBeDefined();
		expect(committed("_docs/05-infrastructure.md")).toContain(
			`\`finalize-build.sh\` sources ${WORDS[count]} ordered phases`,
		);
	});
});
