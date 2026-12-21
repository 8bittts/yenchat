import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
	DRIVER,
	engineTree,
	MIRROR,
	PREP,
	payload,
	put,
	REPO,
	readPlan,
	snapshot,
} from "./fixtures/engine-prep-tree";

// yen-terminal/prepare-engine.sh is the one step between a downloaded engine
// and the engine library. The app's own sources are tracked in yen-app/ and
// yen-terminal/overlays/macos/, so the step may change engine sources only.

const roots: string[] = [];
afterAll(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function tree(): string {
	const root = engineTree();
	roots.push(root);
	return root;
}

function prepare(root: string) {
	const r = spawnSync("/bin/bash", [join(root, DRIVER)], {
		encoding: "utf8",
		timeout: 60_000,
	});
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

const mirror = (root: string, rel: string) => join(root, MIRROR, rel);
const read = (root: string, rel: string) =>
	readFileSync(mirror(root, rel), "utf8");

describe("the engine preparation", () => {
	test("brands and renames the engine sources, and keeps the dependency names", () => {
		const root = tree();
		const r = prepare(root);
		expect(r.status, r.out).toBe(0);
		expect(r.out).toContain("Engine prepared");
		for (const [from, to] of [
			["include/ghostty", "include/yen"],
			["include/ghostty.h", "include/yen.h"],
			["src/build/GhosttyLib.zig", "src/build/YENLib.zig"],
			["src/build/mdgen/main_ghostty_1.zig", "src/build/mdgen/main_yen_1.zig"],
			["src/cli/ghostty.zig", "src/cli/yen.zig"],
			["src/main_ghostty.zig", "src/main_yen.zig"],
			["src/terminfo/ghostty.zig", "src/terminfo/yen.zig"],
			[
				"dist/cmake/ghostty-vt-config.cmake.in",
				"dist/cmake/yen-vt-config.cmake.in",
			],
		] as const) {
			expect(existsSync(mirror(root, from)), from).toBe(false);
			expect(existsSync(mirror(root, to)), to).toBe(true);
		}
		expect(read(root, "src/build_config.zig")).toBe(
			'pub const bundle_id = "com.yenchat.yen";\nconst repo = "https://github.com/ghostty-org/ghostty";\n',
		);
		expect(read(root, "src/config/config-template")).toContain(
			"https://yen.chat/docs/config",
		);
		expect(read(root, "dist/cmake/yen-vt-config.cmake.in")).toBe(
			'set(V "@YEN_VT_VERSION@")\n',
		);
		for (const kept of [
			"build.zig.zon",
			"build.zig.zon.json",
			"src/shell-integration/zsh/ghostty-integration",
		])
			expect(read(root, kept), kept).toContain("ghostty");
	});

	test("installs YEN's Zig sources and every patch of the plan", () => {
		const root = tree();
		expect(prepare(root).status).toBe(0);
		expect(read(root, "build.zig")).toBe(
			readFileSync(join(REPO, "yen-terminal/overlays/build.zig"), "utf8"),
		);
		const overlay = snapshot(join(REPO, "yen-terminal/overlays/src"));
		expect(Object.keys(overlay).length).toBeGreaterThan(0);
		for (const [rel, bytes] of Object.entries(overlay))
			expect(readFileSync(mirror(root, join("src", rel)), "latin1"), rel).toBe(
				bytes,
			);
		const plan = Object.values(readPlan());
		expect(plan.length).toBeGreaterThan(20);
		for (const { target, edits } of plan)
			for (const [edit, places] of Object.entries(edits))
				expect(
					read(root, target).split(payload(edit, "new")).length - 1,
					edit,
				).toBe(places);
	});

	test("leaves the upstream macOS app and its images as they are", () => {
		const root = tree();
		const before = {
			...snapshot(mirror(root, "macos")),
			...snapshot(mirror(root, "images")),
		};
		expect(Object.keys(before).length).toBe(3);
		expect(prepare(root).status).toBe(0);
		expect({
			...snapshot(mirror(root, "macos")),
			...snapshot(mirror(root, "images")),
		}).toEqual(before);
	});

	test("changes nothing on a prepared mirror", () => {
		const root = tree();
		expect(prepare(root).status).toBe(0);
		const once = snapshot(mirror(root, ""));
		const again = prepare(root);
		expect(again.status, again.out).toBe(0);
		expect(again.out).toContain("0 applied");
		expect(snapshot(mirror(root, ""))).toEqual(once);
	});

	for (const gone of [
		"include/ghostty.h",
		"src/cli/ghostty.zig",
		"src/build/mdgen/main_ghostty_1.zig",
		"src/build/GhosttyLib.zig",
		"src/build_config.zig",
		"dist/cmake/ghostty-vt-config.cmake.in",
	])
		test(`fails when upstream moved ${gone}`, () => {
			const root = tree();
			rmSync(mirror(root, gone));
			const r = prepare(root);
			expect(r.status, r.out).not.toBe(0);
			expect(r.out).toContain("ERROR");
			expect(r.out).not.toContain("Engine prepared");
		});

	test("fails without a mirror", () => {
		const root = tree();
		rmSync(mirror(root, ""), { recursive: true });
		const r = prepare(root);
		expect(r.status).not.toBe(0);
		expect(r.out).toContain("no engine mirror");
	});
});

describe("the engine patch plan", () => {
	const apply = (root: string, ...names: string[]) => {
		const r = spawnSync(
			"python3",
			["-B", join(root, PREP, "patch-plan.py"), mirror(root, ""), ...names],
			{ encoding: "utf8" },
		);
		return { status: r.status, out: `${r.stdout}${r.stderr}` };
	};
	/** A mirror that holds every anchor under its branded name, unpatched. */
	const anchors = () => {
		const root = tree();
		for (const { target } of Object.values(readPlan()))
			if (!existsSync(mirror(root, target)))
				put(
					root,
					join(MIRROR, target),
					read(root, target.replace("yen.zig", "ghostty.zig")),
				);
		return root;
	};

	test("names engine sources only, with one payload pair for each edit", () => {
		const plan = readPlan();
		const used = Object.values(plan).flatMap((e) => Object.keys(e.edits));
		expect(new Set(used).size).toBe(used.length);
		expect(readdirSync(join(REPO, PREP, "patches")).sort()).toEqual(
			used.flatMap((edit) => [`${edit}.new`, `${edit}.old`]).sort(),
		);
		for (const [name, { target }] of Object.entries(plan))
			expect(target, name).toMatch(/^(src|include)\//);
	});

	test("no patch changes text that another patch wrote", () => {
		const edits = Object.values(readPlan()).flatMap((e) =>
			Object.keys(e.edits).map((edit) => ({ edit, target: e.target })),
		);
		for (const a of edits)
			for (const b of edits)
				if (a.edit !== b.edit && a.target === b.target)
					expect(
						payload(a.edit, "new").includes(payload(b.edit, "old")),
						`${b.edit} changes the result of ${a.edit}`,
					).toBe(false);
	});

	test("a moved anchor of any edit fails, is named, and writes nothing", () => {
		const root = anchors();
		const files = new Map(
			Object.values(readPlan()).map((e) => [e.target, read(root, e.target)]),
		);
		let checked = 0;
		for (const [name, { target, edits }] of Object.entries(readPlan()))
			for (const edit of Object.keys(edits)) {
				const whole = files.get(target) as string;
				put(
					root,
					join(MIRROR, target),
					whole.replace(payload(edit, "old"), () => "moved by upstream"),
				);
				const before = snapshot(mirror(root, ""));
				const r = apply(root);
				expect(r.status, edit).toBe(1);
				expect(r.out).toContain(`${name}: ${target}: ${edit}: `);
				expect(snapshot(mirror(root, ""))).toEqual(before);
				put(root, join(MIRROR, target), whole);
				checked++;
			}
		expect(checked).toBeGreaterThan(40);
	}, 60_000);

	test("all moved anchors are reported in one run", () => {
		const root = anchors();
		const [first, second] = Object.entries(readPlan());
		if (!first || !second) throw new Error("the plan has fewer than 2 patches");
		for (const [, { target }] of [first, second])
			put(root, join(MIRROR, target), "moved\n");
		const r = apply(root);
		expect(r.status).toBe(1);
		expect(r.out).toContain(`ERROR: ${first[0]}: `);
		expect(r.out).toContain(`ERROR: ${second[0]}: `);
	});

	test("a missing target fails", () => {
		const root = anchors();
		const [name, entry] = Object.entries(readPlan())[0] ?? [];
		if (!name || !entry) throw new Error("empty plan");
		rmSync(mirror(root, entry.target));
		const r = apply(root, name);
		expect(r.status).toBe(1);
		expect(r.out).toContain(`${name}: target missing: ${entry.target}`);
	});

	test("a half-applied patch fails instead of being completed", () => {
		const several = Object.entries(readPlan()).filter(
			([, e]) => Object.keys(e.edits).length > 1,
		);
		expect(several.length).toBeGreaterThan(0);
		for (const [name, { target, edits }] of several) {
			const root = anchors();
			const [edit] = Object.keys(edits) as [string];
			put(
				root,
				join(MIRROR, target),
				read(root, target).replaceAll(payload(edit, "old"), () =>
					payload(edit, "new"),
				),
			);
			const r = apply(root, name);
			expect(r.status, name).toBe(1);
			expect(r.out).toContain("half patched");
		}
	}, 30_000);

	for (const [what, text, problem] of [
		["an empty plan", "{}", "the plan holds no patch"],
		[
			"a duplicate name",
			'{"a":{"target":"x","reason":"y","edits":{"e":1}},"a":{"target":"x","reason":"y","edits":{"e":1}}}',
			"duplicate key: a",
		],
		[
			"a place count of 0",
			'{"a":{"target":"x","reason":"y","edits":{"e":0}}}',
			"places must be a count above 0",
		],
		[
			"an entry without a reason",
			'{"a":{"target":"x","edits":{"e":1}}}',
			"exactly target, reason and edits",
		],
	] as const)
		test(`${what} fails`, () => {
			const root = anchors();
			put(root, join(PREP, "patch-plan.json"), text);
			const r = apply(root);
			expect(r.status).toBe(1);
			expect(r.out).toContain(problem);
		});
});
