import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// The commands, tools and features YEN 2.000 does not have
// (_docs/00-foundation.md → Decisions), and the scan that proves no internal
// document or public page names one. `bun tests/fixtures/removed-names.ts`
// prints the scan that tests/485-removed-names.policy.ts asserts.

const repoRoot = join(import.meta.dir, "../..");

/** Each removed name with the pattern that finds it in prose. */
export const REMOVED: [name: string, pattern: RegExp][] = [
	["yen ide", /\byen ide\b|\byenide\b/g],
	["yen agents", /\byen agents\b/g],
	["yenwhy", /\byenwhy\b/g],
	["IDE features", /\bIDE\b/g],
	["yen web", /\byen web\b/g],
	["browser preview", /(?<!file[ -])\b(?:web|browser)[ -]previews?\b/gi],
	["native browser", /\b(?:native|built-in) (?:WebKit )?browser\b/gi],
	["Browser Split", /\bbrowser split\b/gi],
	["WebPreview", /\bWebPreview/g],
	["WebKit", /\bWebKit\b/g],
	["yen update", /\byen update\b/g],
	["yen bios", /\bbios\b/gi],
	["yengit", /\b(?:yengit|gitlazy|gityen)\b/g],
	["lazygit", /\blazygit\b/gi],
	["btop", /\bbtop\b|\byen (?:monitor|resources)\b/gi],
	["fastfetch", /\bfastfetch\b|\byen (?:fetch|fast)\b/gi],
	["yen files and yen fm", /[`>](?:files|fm)[`<]|\byen (?:files|fm)\b/g],
	["ya", /[`>]ya[`<]/g],
	["bundled fd", /\b(?:bundled|bundles|vendored) `?fd\b/gi],
	["bundled rg", /\b(?:bundled|bundles|vendored) `?rg\b|\bripgrep\b/gi],
	[
		"Screenshot",
		/Cmd \+ Shift \+ S\b|\bScreenshot \(|\btakes? a screenshot\b|\bscreenshot toast|ScreenCaptureKit|NSScreenCapture/g,
	],
	["YouTube wallpaper", /\bYouTube|\byt-dlp\b/gi],
	["standalone MovingPaper", /\bstandalone MovingPaper\b/gi],
	[
		"welcome banner",
		/\bwelcome (?:banner|message)\b|YEN_WELCOME_SHOWN|\byen-welcome\b/gi,
	],
	["onboarding", /\bonboarding/gi],
	["Dock tile plug-in", /\bDock ?Tile(?:Plugin)?\b/gi],
	["custom app icon", /\bmacos-icon\b|\bCustomIcon/g],
	["btc.email", /\bbtc\.email\b|\bBitcoin\b/gi],
	["retirement line", /\bretired YEN command\b|\bretirement line\b/gi],
];

/** The internal documents and the public pages the scan reads. */
const SCANNED = [
	":(glob)_docs/*.md",
	"AGENTS.md",
	"README.md",
	"CONTRIBUTING.md",
	"scripts/00-scripts-readme.md",
	"tests/00-tests-readme.md",
	":(glob).agents/skills/update-yen/**/*.md",
	":(glob)yen-cli/**/*.md",
	":(glob)yen-terminal/**/*.md",
	":(exclude)yen-terminal/ghostty",
	"public/README.md",
	"public/llms.txt",
	"public/skills.md",
	"app/docs/docs-client.tsx",
	"app/terms/terms-client.tsx",
	"components/docs/legal-privacy-content.tsx",
	"app/home-client.tsx",
	":(glob)components/home/*.tsx",
	":(glob)components/shared/*.tsx",
	"app/layout.tsx",
	"app/manifest.ts",
	"lib/seo.ts",
];

/** Files the scan leaves out, each with its reason. */
export const EXCLUDED = new Map([
	["_docs/00-foundation.md", "the decision record names what was removed"],
	["_docs/16-rebuild.md", "the record of the rebuild against 1.313"],
	["_docs/todos.md", "the backlog that holds the removal work"],
]);

export interface Allowed {
	path: string;
	/** Text, with whitespace collapsed, that must hold the match. */
	text: string;
	reason: string;
	/**
	 * The statement belongs to the gate or build step it describes and changes
	 * with it, so the text may already be gone.
	 */
	pending?: true;
}

const GATE = "names what a release gate reads today; it changes with that gate";
const ENGINE =
	"describes the engine preparation; it changes with that pipeline";

/** Named uses that describe something YEN has or a rule that keeps a thing out. */
export const ALLOWED: Allowed[] = [
	{
		path: "_docs/04-security.md",
		text: "Custom app icon (`macos-icon` and its frame, colors and file keys) | Opted out",
		reason: "the baseline decision that keeps the engine's icon keys unread",
	},
	{
		path: "_docs/04-security.md",
		text: "`macos-icon-ghost-color` key",
		reason: "a config key the engine still parses, listed as a name residue",
	},
	{
		path: "_docs/05-infrastructure.md",
		text: "`NSScreenCaptureUsageDescription` | Must stay absent",
		reason: "the rule that keeps the usage string out of the bundle",
	},
	{
		path: "_docs/10-gtm.md",
		text: "YouTube privacy-enhanced embeds on the website",
		reason: "the video embeds on the website, not an app feature",
	},
	{
		path: "app/docs/docs-client.tsx",
		text: "https://www.youtube-nocookie.com/embed/",
		reason: "the Dictation demo video embedded in the manual",
	},
	{
		path: "app/docs/docs-client.tsx",
		text: "without it the YouTube player never builds",
		reason: "the reason beside the embedded player's sandbox value",
	},
	{
		path: "components/docs/legal-privacy-content.tsx",
		text: "pages with a video load YouTube&apos;s privacy-enhanced player from youtube-nocookie.com. YouTube receives your IP address",
		reason: "the website's embedded videos, not an app feature",
	},
	{
		path: ".agents/skills/update-yen/references/vendor-audit.md",
		text: "YEN bundles no `ya`",
		reason: "says the bundle has no such tool",
	},
	{
		path: "components/shared/footer.tsx",
		text: "https://btc.email",
		reason: "a site link to a separate service, not a YEN feature",
	},
	{
		path: "_docs/04-security.md",
		text: "| `Resources/bin/lazygit` | `binary:ghostty`",
		reason: GATE,
		pending: true,
	},
	{
		path: "_docs/04-security.md",
		text: "| `Resources/bin/fastfetch` | `binary:ghostty`",
		reason: GATE,
		pending: true,
	},
	{
		path: "_docs/04-security.md",
		text: "`Contents/PlugIns/DockTilePlugin.plugin/Contents/MacOS/DockTilePlugin` to exist",
		reason: GATE,
		pending: true,
	},
	{
		path: "_docs/05-infrastructure.md",
		text: "command-palette, Settings, keyboard, web-preview and utility-window suites",
		reason: GATE,
		pending: true,
	},
	{
		path: "_docs/04-security.md",
		text: "`YENPackageMeta.swift` aliases DockTilePlugin needs",
		reason: ENGINE,
		pending: true,
	},
	{
		path: "scripts/00-scripts-readme.md",
		text: "Removes the retired Dock tile plug-in target from the generated project",
		reason: ENGINE,
		pending: true,
	},
	{
		path: "scripts/00-scripts-readme.md",
		text: "Runs the bundled CLI's `yen web` commands from a pane of the candidate's copy",
		reason: "the row of a guest check that retires with its script",
		pending: true,
	},
];

export interface Hit {
	path: string;
	name: string;
	context: string;
	allowed: Allowed | undefined;
}

const collapse = (text: string) => text.replace(/\s+/g, " ");

/** Every removed name in `source`; a match counts as allowed only inside an allowed text. */
export function findRemoved(
	path: string,
	source: string,
	allowedTexts: Allowed[] = ALLOWED,
): Hit[] {
	const text = collapse(source);
	const spans = allowedTexts
		.filter((entry) => entry.path === path)
		.flatMap((entry) => {
			const out: { entry: Allowed; start: number; end: number }[] = [];
			let start = text.indexOf(entry.text);
			while (start >= 0) {
				out.push({ entry, start, end: start + entry.text.length });
				start = text.indexOf(entry.text, start + 1);
			}
			return out;
		});
	return REMOVED.flatMap(([name, pattern]) =>
		[...text.matchAll(pattern)].map((match) => {
			const end = match.index + match[0].length;
			return {
				path,
				name,
				context: text.slice(Math.max(0, match.index - 50), end + 50),
				allowed: spans.find((s) => s.start <= match.index && end <= s.end)
					?.entry,
			};
		}),
	);
}

export function scannedFiles(): string[] {
	return execFileSync("git", ["ls-files", "-z", "--", ...SCANNED], {
		cwd: repoRoot,
		encoding: "utf8",
	})
		.split("\0")
		.filter((path) => path !== "" && !EXCLUDED.has(path))
		.sort();
}

export function scan(): { files: string[]; hits: Hit[] } {
	const files = scannedFiles();
	const hits = files.flatMap((path) =>
		findRemoved(path, readFileSync(join(repoRoot, path), "utf8")),
	);
	return { files, hits };
}

if (import.meta.main) {
	const { files, hits } = scan();
	const found = hits.filter((hit) => !hit.allowed);
	const lines = [
		`names scanned (${REMOVED.length}): ${REMOVED.map(([name]) => name).join(", ")}`,
		`files scanned (${files.length}): ${files.join(", ")}`,
		...[...EXCLUDED].map(([path, reason]) => `not scanned: ${path}: ${reason}`),
		...hits.flatMap(({ path, name, allowed }) =>
			allowed ? [`allowed: ${path}: ${name}: ${allowed.reason}`] : [],
		),
		...found.map((hit) => `FOUND: ${hit.path}: ${hit.name}: ${hit.context}`),
		`${found.length} removed names found, ${hits.length - found.length} allowed uses`,
	];
	process.stdout.write(`${lines.join("\n")}\n`);
	process.exit(found.length > 0 || files.length === 0 ? 1 : 0);
}
