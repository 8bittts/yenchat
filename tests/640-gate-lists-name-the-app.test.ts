import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";

// The release gates read lists of bundle paths. A path that left the app stops
// every candidate when it is required, and hides a new file when it is allowed.
// So each listed path must have a source in this checkout, and a deleted source
// fails here and not first in a candidate's gates.

const ROOT = join(import.meta.dir, "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const json = <T>(path: string) => JSON.parse(read(path)) as T;
const lines = (path: string) =>
	read(path)
		.split("\n")
		.filter((line) => line.trim() !== "" && !line.startsWith("#"));

const tracked = spawnSync("git", ["ls-files", "-z"], {
	cwd: ROOT,
	encoding: "utf8",
	maxBuffer: 64 * 1024 * 1024,
}).stdout.split("\0");
const files = new Set(tracked);
const holds = (path: string) =>
	files.has(path) || tracked.some((file) => file.startsWith(`${path}/`));

const RES = "Contents/Resources/";
const CUSTOM = "yen-terminal/customizations";
const SPARKLE = "Contents/Frameworks/Sparkle.framework/";
const pins = Object.keys(
	json<{ files: Record<string, unknown> }>("scripts/release/sparkle-pins.json")
		.files,
);
const share = json<{ files: { path: string }[] }>(
	"yen-app/engine-share.json",
).files.map((file) => file.path);
const project = json<{ bundle: { resources: { name: string }[] } }>(
	"rebuild/tracked/project-model.json",
).bundle.resources.map((resource) => resource.name);
const nibs = new Set(
	tracked
		.filter((file) => file.endsWith(".xib"))
		.map((file) => `${basename(file, ".xib")}.nib`),
);

/** What a build always makes, and the folders that hold the rest. */
const BUILT = new Set([
	"Contents/Frameworks",
	"Contents/Info.plist",
	"Contents/MacOS",
	"Contents/MacOS/yen",
	"Contents/PkgInfo",
	"Contents/Resources",
	"Contents/Resources/bin",
	"Contents/_CodeSignature",
]);

/** A resource whose name in the app is not that of its source. */
const RENAMED: Record<string, () => boolean> = {
	"Assets.car": () => project.includes("Assets.xcassets"),
	"Metadata.appintents": () =>
		tracked.some((file) => file.includes("/App Intents/")),
	Notices: () => holds(`${CUSTOM}/notices`),
	"YEN.icns": () => project.includes("YEN.icon"),
	"YENMenuMark.svg": () => files.has(`${CUSTOM}/icons/YENMenuMark.svg`),
	fonts: () => holds(`${CUSTOM}/fonts`),
	"yazi-config": () => holds(`${CUSTOM}/yazi-config`),
	"yen/shell-integration/bash/yen.bash": () =>
		files.has(`${CUSTOM}/shell-integration/bash/yen-integration.bash`),
	"yen/shell-integration/zsh/yen-integration": () =>
		files.has(`${CUSTOM}/shell-integration/zsh/yen-integration.zsh`),
	"yen/version.json": () => files.has("public/stable/version.json"),
};

function toolHasSource(name: string): boolean {
	return [
		`${CUSTOM}/bin/${name}`,
		`yen-cli/bin/${name}`,
		`${name}/build.sh`,
		`scripts/lib/${name}.zig`,
		`yen-terminal/.${name}-baseline`,
	].some((path) => files.has(path));
}

function resourceHasSource(path: string): boolean {
	const [top = ""] = path.split("/");
	if (RENAMED[path]) return RENAMED[path]();
	if (path.endsWith(".nib")) return nibs.has(path);
	if (top === "bin") return toolHasSource(basename(path));
	if (top === "commands" || top === "lib") return holds(`yen-cli/${path}`);
	if (top === "Notices")
		return files.has(`${CUSTOM}/notices/${basename(path)}`);
	if (top === "fonts") return files.has(`${CUSTOM}/${path}`);
	if (path === top) return project.includes(path);
	return share.some((file) => file === path || file.startsWith(`${path}/`));
}

function hasSource(path: string): boolean {
	if (BUILT.has(path)) return true;
	if (`${path}/` === SPARKLE) return pins.length > 0;
	if (path.startsWith(SPARKLE))
		return pins.includes(path.slice(SPARKLE.length));
	return path.startsWith(RES) && resourceHasSource(path.slice(RES.length));
}

/** The bundle paths a text names, with the escapes of a pattern removed. */
const named = (text: string) =>
	[...text.replaceAll("\\", "").matchAll(/Contents\/[\w./+-]*\w/g)].map(
		([path]) => path,
	);

const LISTS: Record<string, string[]> = {
	"scripts/lib/bundle-entries.txt": lines("scripts/lib/bundle-entries.txt"),
	"scripts/lib/bundle-required-resources.txt": lines(
		"scripts/lib/bundle-required-resources.txt",
	).map((line) => line.split(/\s+/)[2] ?? line),
	"scripts/lib/bundle-arch-policy.sh": named(
		read("scripts/lib/bundle-arch-policy.sh"),
	),
	"scripts/lib/fingerprint-allowlist.txt": lines(
		"scripts/lib/fingerprint-allowlist.txt",
	).flatMap(named),
	"scripts/release/text-allowances.json": json<{
		allowances: { path: string }[];
	}>("scripts/release/text-allowances.json").allowances.map((a) => a.path),
	"scripts/lib/required-app-bins.sh": [
		...(
			read("scripts/lib/required-app-bins.sh").match(
				/REQUIRED_APP_BINS=\(([\s\S]*?)\)/,
			)?.[1] ?? ""
		).matchAll(/"([^"]+)"/g),
	].map((match) => `${RES}bin/${match[1]}`),
};

describe("each list of the release gates names only what this app holds", () => {
	for (const [list, paths] of Object.entries(LISTS))
		test(list, () => {
			expect(paths.length).toBeGreaterThan(0);
			expect(
				paths.filter((path) => !hasSource(path)),
				`these paths of ${list} have no source; remove each line whose file left the app`,
			).toEqual([]);
		});

	test("scripts/release/sparkle-pins.json pins what the app may hold", () => {
		const entries = LISTS["scripts/lib/bundle-entries.txt"] ?? [];
		expect(
			entries
				.filter((path) => path.startsWith(SPARKLE))
				.map((path) => path.slice(SPARKLE.length))
				.sort(),
		).toEqual([...pins].sort());
	});

	test("scripts/lib/bundled-script-tools-allowlist.txt quotes lines that exist", () => {
		const allowed = lines("scripts/lib/bundled-script-tools-allowlist.txt");
		expect(allowed.length).toBeGreaterThan(0);
		for (const line of allowed) {
			const at = line.indexOf("|");
			const source = read(`${CUSTOM}/${line.slice(0, at)}`).split("\n");
			expect(source, line).toContain(line.slice(at + 1));
		}
	});

	test("a path whose source is gone is found in each folder", () => {
		for (const path of [
			"Contents/CodeResources",
			`${RES}About.nib`,
			`${RES}bin/lazygit`,
			`${RES}commands/core/help`,
			`${RES}fixtures`,
			`${RES}fonts/Gone.ttf`,
			`${RES}man/man9/yen.9`,
			`${RES}Notices/Gone.txt`,
			`${SPARKLE}Versions/B/Gone`,
			"Contents/PlugIns",
		])
			expect(hasSource(path), path).toBe(false);
	});
});

test("no allowance covers a build path in the app executable", () => {
	expect(
		lines("scripts/lib/fingerprint-allowlist.txt").filter((line) =>
			line.includes("zig_global_cache"),
		),
	).toEqual([]);
});
