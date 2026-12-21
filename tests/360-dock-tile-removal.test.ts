import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Version 2.000 ships no Dock tile plug-in and no alternate app icons
// (`_docs/todos.md` → 2.000 trim). The `macos-icon` keys stay engine config
// keys: the engine still parses them, and the app no longer reads them.
// These are the contracts of that removal in both pipelines, read from the
// tracked host, the overlay sources and the reference pipeline's scripts.

const repoRoot = process.cwd();
const read = (rel: string) => readFileSync(join(repoRoot, rel), "utf8");
const exists = (rel: string) => existsSync(join(repoRoot, rel));

const FEATURES = "macos/Sources/Features";

/** Generated-tree paths of the upstream files the removal deletes from the host. */
const INHERITED_REMOVED = [
	"Custom App Icon/AppIcon.swift",
	"Custom App Icon/ColorizedYENIconImage.swift",
	"Custom App Icon/ColorizedYENIconView.swift",
	"Custom App Icon/DockTilePlugin.swift",
	"Custom App Icon/Extensions/Notification+AppIcon.swift",
	"Custom App Icon/Extensions/UserDefaults+AppIcon.swift",
	"About/AboutViewModel.swift",
	"About/CyclingIconView.swift",
].map((rel) => `${FEATURES}/${rel}`);

/** Overlay files the removal deletes, as paths under `yen-terminal/overlays/`. */
const OVERLAY_REMOVED = [
	`${FEATURES}/Custom App Icon/ColorizedYENIcon.swift`,
	"macos/Tests/ColorizedGhosttyIconTests.swift",
	"macos/Tests/App/AppDelegateIconTests.swift",
];

const CATALOG = "yen-app/inherited/macos/Assets.xcassets";
const RETIRED_ART = ["Alternate Icons", "Custom Icon"];
const PBXPROJ = "yen-app/YEN.xcodeproj/project.pbxproj";

/** Swift sources the app and its tests compile from the tracked host. */
function swiftFiles(rel: string): string[] {
	const out: string[] = [];
	const walk = (dir: string) => {
		for (const e of readdirSync(join(repoRoot, dir), { withFileTypes: true })) {
			const child = `${dir}/${e.name}`;
			if (e.isDirectory()) walk(child);
			else if (e.name.endsWith(".swift")) out.push(child);
		}
	};
	walk(rel);
	return out;
}

const SWIFT_ROOTS = [
	"yen-terminal/overlays/macos/Sources",
	"yen-terminal/overlays/macos/Tests",
	"yen-app/inherited/macos/Sources",
	"yen-app/inherited/macos/Tests",
];

function retiredPaths(group: string): string[] {
	return read("scripts/lib/overlay-data/retired-paths.tsv")
		.trim()
		.split("\n")
		.map((row) => row.split("\t"))
		.filter(([g]) => g === group)
		.map(([, path]) => path ?? "");
}

describe("Dock tile removal: tracked host", () => {
	const project = read(PBXPROJ);

	test("the project has no plug-in target, product, embed phase or condition", () => {
		expect(project).not.toMatch(/name = DockTilePlugin;/);
		expect(project).not.toContain("DockTilePlugin.plugin");
		expect(project).not.toContain("Copy DockTilePlugin");
		expect(project).not.toContain("DOCK_TILE_PLUGIN");
		expect(project).not.toContain("com.yenchat.yen-dock-tile");
		expect(project).not.toContain("com.apple.product-type.bundle;");
		expect(project).not.toMatch(/dstSubfolderSpec = 13;/);
		expect(project).toContain("name = YEN;");
	});

	test("the app target depends on no other target and the project lists 3 targets", () => {
		const block = project.slice(project.indexOf("targets = ("));
		const list = block.slice(0, block.indexOf(");"));
		expect(list.match(/\/\* [A-Za-z]+ \*\//g)).toEqual([
			"/* YEN */",
			"/* YENTests */",
			"/* YENUITests */",
		]);
		expect(project).not.toContain("remoteInfo = DockTilePlugin;");
	});

	test("the project model holds no plug-in scope, resource or phase anchor", () => {
		const model = JSON.parse(read("rebuild/tracked/project-model.json"));
		expect(Object.keys(model.settings).sort()).toEqual([
			"YEN",
			"YENTests",
			"YENUITests",
			"project",
		]);
		const resources = model.bundle.resources as { target: string }[];
		expect(resources.map((r) => r.target)).not.toContain("DockTilePlugin");
		for (const s of model.bundle.scripts as { after: string }[])
			expect(s.after).not.toContain("DockTile");
	});

	test("Info.plist declares no Dock tile plug-in, and its derivation adds none", () => {
		expect(read("yen-app/inherited/macos/YEN-Info.plist")).not.toContain(
			"NSDockTilePlugIn",
		);
		const added = read("yen-app/derivations/macos/YEN-Info.plist.diff")
			.split("\n")
			.filter((l) => l.startsWith("+") && l.includes("NSDockTilePlugIn"));
		expect(added).toEqual([]);
	});

	test("the inherited icon and About files and their derivations are gone", () => {
		expect(INHERITED_REMOVED.length).toBe(8);
		expect(
			INHERITED_REMOVED.flatMap((rel) => [
				`yen-app/inherited/${rel}`,
				`yen-app/derivations/${rel}.diff`,
			]).filter(exists),
		).toEqual([]);
	});

	test("the app catalog keeps the YEN icon set and drops the alternate icon art", () => {
		const entries = readdirSync(join(repoRoot, CATALOG)).sort();
		expect(entries).toEqual([
			"AccentColor.colorset",
			"AppIconImage.imageset",
			"Contents.json",
			"JPTheCat.dataset",
			"ResetZoom.imageset",
		]);
		for (const dir of RETIRED_ART) expect(entries).not.toContain(dir);
		const appIcon = readdirSync(
			join(repoRoot, CATALOG, "AppIconImage.imageset"),
		).sort();
		expect(appIcon).toEqual([
			"Contents.json",
			"macOS-AppIcon-1024px.png",
			"macOS-AppIcon-256px-128pt@2x.png",
			"macOS-AppIcon-512px.png",
		]);
		expect(exists("yen-app/inherited/images/YEN.icon/icon.json")).toBe(true);
		expect(exists("yen-terminal/customizations/icons/Yen.icns")).toBe(true);
	});
});

describe("Dock tile removal: app sources", () => {
	const files = SWIFT_ROOTS.flatMap(swiftFiles);
	const text = Object.fromEntries(files.map((f) => [f, read(f)]));

	test("the scan has a file set", () => {
		expect(files.length).toBeGreaterThan(300);
	});

	test("the removed overlay files are gone", () => {
		expect(
			OVERLAY_REMOVED.filter((rel) => exists(`yen-terminal/overlays/${rel}`)),
		).toEqual([]);
	});

	const FORBIDDEN: [RegExp, string][] = [
		[/\bDockTilePlugin\b|NSDockTilePlugIn/, "the Dock tile plug-in"],
		[/\bAppIcon(?:Updater|Actor)?\b/, "the app icon record or updater"],
		[/\bColorizedYENIcon\w*/, "the colorized icon"],
		[/\byenIconDidChange\b|iconDidChange/, "the icon change notice"],
		[/CustomYENIcon/, "a stored icon preference"],
		[/NSWorkspace\.shared\.setIcon/, "a write of the bundle icon"],
		[/\bupdateAppIcon\b|\bbundledAppIcon\b/, "the icon update"],
		[
			/"(?:Blueprint|Chalkboard|Glass|Holographic|Microchip|Paper|Retro|Xray)Image"/,
			"an alternate icon asset",
		],
		[/"CustomIcon[A-Z]\w*"/, "a colorized icon layer"],
	];

	test("no Swift source names the plug-in, the icon record, a stored icon key or the alternate art", () => {
		const hits: string[] = [];
		for (const [path, body] of Object.entries(text)) {
			// The engine config types keep the `macos-icon` enum the bridge parses.
			if (path.endsWith("/YEN/Ghostty.ConfigTypes.swift")) continue;
			body.split("\n").forEach((line, i) => {
				for (const [p, label] of FORBIDDEN)
					if (p.test(line)) hits.push(`${path}:${i + 1} ${label}`);
			});
		}
		expect(hits).toEqual([]);
	});

	test("only the config bridge and its tests read the macos-icon values", () => {
		const reader =
			/\.macos(?:Icon|CustomIcon|IconFrame|IconGhostColor|IconScreenColor)\b/;
		const readers = files.filter((f) => reader.test(text[f] ?? ""));
		expect(readers.sort()).toEqual([
			"yen-app/inherited/macos/Sources/YEN/Ghostty.Config.swift",
			"yen-terminal/overlays/macos/Tests/Ghostty/ConfigTests.swift",
		]);
	});

	test("the config bridge still declares all 5 keys, so a 1.313 line still loads", () => {
		const bridge = read(
			"yen-app/inherited/macos/Sources/YEN/Ghostty.Config.swift",
		);
		for (const key of [
			"macos-icon",
			"macos-icon-frame",
			"macos-icon-ghost-color",
			"macos-icon-screen-color",
		])
			expect(bridge).toContain(`let key = "${key}"`);
		expect(bridge).toContain('"macos-custom-icon"');
	});

	test("no engine patch removes or renames a macos-icon key", () => {
		const plan = read("scripts/lib/overlay-patch-plan.json");
		expect(plan).not.toMatch(/macos-icon|macos-custom-icon/);
		const patches = readdirSync(join(repoRoot, "scripts/lib/patches"));
		expect(patches.length).toBeGreaterThan(0);
		for (const p of patches)
			expect(read(`scripts/lib/patches/${p}`), p).not.toMatch(
				/macos-icon|macos-custom-icon/,
			);
	});

	test("Settings offers no icon row", () => {
		const settings = swiftFiles(
			"yen-terminal/overlays/macos/Sources/Features/Settings",
		);
		expect(settings.length).toBeGreaterThan(10);
		for (const f of settings)
			expect(read(f), f).not.toMatch(
				/macos-icon|macos-custom-icon|macosIcon|macosCustomIcon/,
			);
	});
});

describe("Dock tile removal: reference pipeline", () => {
	test("the project phase deletes the Info.plist key and the plug-in target", () => {
		const phase = read("scripts/lib/overlay-phases/03-project.sh");
		expect(phase).toMatch(/plist_delete "\$INFO_PLIST" "NSDockTilePlugIn"/);
		expect(phase).toMatch(
			/python3 "\$REPO_ROOT\/scripts\/lib\/remove-pbxproj-target\.py" "\$PBXPROJ_FILE" DockTilePlugin \|\| exit 1/,
		);
		expect(exists("scripts/lib/remove-pbxproj-target.py")).toBe(true);
	});

	test("the icon phase deletes the alternate icon art and fails if it stays", () => {
		const phase = read("scripts/lib/overlay-phases/04-icons.sh");
		for (const dir of RETIRED_ART) expect(phase).toContain(`"${dir}"`);
		expect(phase).toMatch(/Retired icon art still present[\s\S]*?exit 1/);
	});

	test("the copy phase deletes every retired icon file from the generated tree", () => {
		const declared = retiredPaths("dock-tile").sort();
		expect(declared).toEqual(
			[...INHERITED_REMOVED, ...OVERLAY_REMOVED]
				.map((rel) => `ghostty/${rel}`)
				.sort(),
		);
		expect(read("scripts/lib/overlay-phases/06-copy.sh")).toMatch(
			/^remove_overlay_retired_files dock-tile$/m,
		);
	});

	test("no upstream path list requires a retired icon file", () => {
		const paths = read("scripts/lib/ghostty-paths.sh");
		for (const rel of [...INHERITED_REMOVED, ...OVERLAY_REMOVED])
			expect(paths).not.toContain(`ghostty/${rel}"`);
	});

	test("the pair manifest pins no removed overlay", () => {
		const manifest = read("yen-terminal/.overlay-upstream-pairs.txt");
		for (const rel of OVERLAY_REMOVED) expect(manifest).not.toContain(rel);
	});
});

describe("Dock tile removal: release checks", () => {
	test("no release list names the plug-in's files", () => {
		for (const rel of [
			"scripts/lib/bundle-arch-policy.sh",
			"scripts/lib/build-paths.sh",
			"scripts/lib/verify-macos-floor.sh",
		])
			expect(read(rel), rel).not.toContain("DockTilePlugin");
	});

	test("the artifact gate fails a bundle with a plug-in folder or the Info.plist key", () => {
		const gate = read("scripts/05-detect-failures.sh");
		expect(gate).not.toContain("com.yenchat.yen-dock-tile");
		expect(gate).toMatch(
			/\[ -e "\$BUILT_APP\/Contents\/PlugIns" \] && fail "Contents\/PlugIns is present/,
		);
		expect(gate).toMatch(
			/Print :NSDockTilePlugIn[\s\S]{0,200}fail "NSDockTilePlugIn should be absent/,
		);
	});

	test("the branding gate requires the plug-in source, target and key to stay retired", () => {
		const gate = read("scripts/04-verify-branding.sh");
		expect(gate).not.toContain("DOCKTILE_SWIFT");
		expect(gate).toMatch(/Check 38: the Dock tile plug-in stays retired/);
		expect(gate).toMatch(/name = DockTilePlugin;[\s\S]{0,200}add_issue/);
		expect(gate).toMatch(/NSDockTilePlugIn[\s\S]{0,200}add_issue/);
	});
});
