import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { hostInputPaths } from "../scripts/rebuild/lib/host-inputs";

// The host's bundle phase runs the resource driver through a view of declared
// inputs. The view may hold only what the driver reads, so a change to another
// script does not make a recorded build stale, and the app icon comes from its
// tracked file, not from a place in the engine mirror.

const root = join(import.meta.dir, "..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");
const view = (
	JSON.parse(read("rebuild/tracked/project-model.json")) as {
		bundle: { scripts: { view: { at: string; from: string }[] }[] };
	}
).bundle.scripts.flatMap((s) => s.view);

const DRIVER_FILES = [
	"yen-terminal/customizations/bundle-yen-resources.sh",
	...readdirSync(join(root, "scripts/lib/bundle-resource-phases")).map(
		(name) => `scripts/lib/bundle-resource-phases/${name}`,
	),
	"yen-pdfthumb/build.sh",
	"yen-svgthumb/build.sh",
	"yen-vidthumb/build.sh",
];

describe("the bundle view", () => {
	test("lists each scripts/lib file or folder that the driver reads, not the folder", () => {
		const entries = view
			.map((v) => v.at)
			.filter((at) => at === "scripts/lib" || at.startsWith("scripts/lib/"))
			.sort();
		expect(entries).not.toContain("scripts/lib");
		const named = new Set(
			DRIVER_FILES.flatMap((file) =>
				[
					...read(file)
						.replace(/^\s*#.*$/gm, "")
						.matchAll(/scripts\/lib\/([A-Za-z0-9_-]+(?:\.[a-z]+)?)/g),
				].map((m) => `scripts/lib/${m[1]}`),
			),
		);
		expect(named.size).toBeGreaterThan(3);
		expect(entries).toEqual([...named].sort());
	});

	test("holds each tracked path at its own name", () => {
		expect(view.filter((v) => v.at !== v.from)).toEqual([]);
	});

	test("takes only the engine's share folder from the mirror", () => {
		expect(
			view
				.map((v) => v.from)
				.filter((p) => p.startsWith("yen-terminal/ghostty")),
		).toEqual(["yen-terminal/ghostty/zig-out/share"]);
	});

	test("every script in the view reads no scripts/lib file outside it", () => {
		const at = view.map((v) => v.at);
		const scripts = at
			.filter((p) => p.startsWith("scripts/lib/") && existsSync(join(root, p)))
			.filter((p) => statSync(join(root, p)).isFile() && p.endsWith(".sh"));
		expect(scripts.length).toBeGreaterThan(0);
		for (const script of scripts)
			for (const m of read(script)
				.replace(/^\s*#.*$/gm, "")
				.matchAll(/scripts\/lib\/([A-Za-z0-9_-]+\.[a-z]+)/g))
				expect(at, script).toContain(`scripts/lib/${m[1]}`);
	});

	test("no engine preparation file is an input of the app build", () => {
		const inputs = hostInputPaths(root);
		expect(inputs.length).toBeGreaterThan(0);
		for (const path of ["scripts/lib", "scripts/lib/engine-prep"])
			expect(inputs).not.toContain(path);
	});
});

test("the driver installs the tracked app icon", () => {
	const phase = read("scripts/lib/bundle-resource-phases/01-themes.sh");
	expect(phase).toContain(
		'cp -f "$CUSTOMIZATIONS_DIR/icons/Yen.icns" "$APP_PATH/Contents/Resources/YEN.icns"',
	);
	expect(
		existsSync(join(root, "yen-terminal/customizations/icons/Yen.icns")),
	).toBe(true);
});
