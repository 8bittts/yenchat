import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Commands, tools and features YEN 2.000 does not have
// (_docs/00-foundation.md → Decisions), and the scan that proves no internal
// document or public page names one. `bun tests/fixtures/removed-names.ts`
// prints the scan that tests/485-removed-names.policy.ts asserts.

const repoRoot = join(import.meta.dir, "../..");

/**
 * The removed names that could come back by accident, each with the pattern
 * that finds it in prose: a public page rewritten from 1.x copy, an engine
 * update that brings an upstream feature, or a tool added to the bundle again.
 */
export const REMOVED: [name: string, pattern: RegExp][] = [
	["IDE commands", /\byen ide\b|\byenide\b|\byen agents\b|\byenwhy\b/g],
	["IDE features", /\bIDE\b/g],
	[
		"browser preview",
		/(?<!file[ -])\b(?:web|browser)[ -]previews?\b|\b(?:native|built-in) (?:WebKit )?browser\b|\bbrowser split\b|\byen web\b/gi,
	],
	["yen update", /\byen update\b/g],
	["lazygit", /\b(?:lazygit|yengit)\b/gi],
	["btop", /\bbtop\b/gi],
	["fastfetch", /\bfastfetch\b/gi],
	[
		"other bundled tools",
		/\b(?:ripgrep|yt-dlp)\b|\b(?:bundled|bundles|vendored) `?(?:fd|rg)\b/gi,
	],
	["first-run screens", /\bonboarding|\bwelcome (?:banner|message)\b/gi],
	["Dock tile plug-in", /\bDock ?Tile(?:Plugin)?\b/gi],
	["custom app icon", /\bmacos-icon\b|\bCustomIcon/g],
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
}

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
