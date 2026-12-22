import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { SHARED_MAC_ENV } from "../scripts/rebuild/lib/isolated-launch";
import { OPERATOR_ROOTS } from "../scripts/rebuild/lib/operator-state";

// A copy that runs beside the operator's own YEN must keep every state path in
// its fixture home (_docs/16-rebuild.md → State isolation). The expected names
// come from what the 2.000 app, CLI and shell files read, so a new state
// override or state file that the harness does not know fails here.

const root = join(import.meta.dir, "..");

function tracked(...paths: string[]): string {
	const list = Bun.spawnSync(["git", "ls-files", "-z", ...paths], {
		cwd: root,
	});
	const files = list.stdout.toString().split("\0").filter(Boolean);
	expect(files.length).toBeGreaterThan(0);
	return files
		.filter((file) => existsSync(join(root, file)))
		.map((file) => readFileSync(join(root, file), "utf8"))
		.join("\n");
}

const cli = tracked("yen-cli", "yen-terminal/customizations/shell-integration");
const app = tracked(
	"yen-terminal/overlays/macos/Sources",
	"yen-app/inherited/macos/Sources",
);

/** Variables that no YEN source names: the system, the shell and the engine read them. */
const READ_OUTSIDE_YEN = [
	"CFFIXED_USER_HOME",
	"HOME",
	"XDG_CACHE_HOME",
	"XDG_CONFIG_HOME",
	"XDG_STATE_HOME",
	"ZDOTDIR",
];

/** State files the operator's own tools rewrite at any time, so a digest of them proves nothing. */
const LIVE_FILES = [
	".local/state/yen/claude-limits.json",
	".local/state/yen/token-usage.json",
];

describe("the shared-Mac launch environment", () => {
	test("redirects every home path the CLI lets a variable move", () => {
		const moved = [...cli.matchAll(/\$\{(YEN_[A-Z_]+):-\$HOME\//g)].map(
			(match) => match[1] as string,
		);
		expect(moved).toContain("YEN_SESSIONS_DIR");
		for (const name of moved)
			expect(Object.keys(SHARED_MAC_ENV)).toContain(name);
	});

	test("names no variable that 2.000 does not read", () => {
		const unread = Object.keys(SHARED_MAC_ENV).filter(
			(name) =>
				!READ_OUTSIDE_YEN.includes(name) &&
				!cli.includes(name) &&
				!app.includes(`"${name}"`),
		);
		expect(unread).toEqual([]);
		for (const name of READ_OUTSIDE_YEN)
			expect(Object.keys(SHARED_MAC_ENV)).toContain(name);
	});

	test("puts every value inside the fixture home", () => {
		for (const value of Object.values(SHARED_MAC_ENV))
			expect(value).toMatch(/^<fixture-home>(\/|$)/);
	});
});

describe("the operator roots", () => {
	test("cover every state path under the home that a YEN source names", () => {
		const named = new Set(
			[
				...`${cli}\n${app}`.matchAll(/\.local\/state\/yen\/[a-z-]+(\.json)?/g),
			].map((match) => match[0]),
		);
		expect(named).toContain(".local/state/yen/zmx");
		const uncovered = [...named].filter(
			(path) => !OPERATOR_ROOTS.includes(path) && !LIVE_FILES.includes(path),
		);
		expect(uncovered).toEqual([]);
	});
});
