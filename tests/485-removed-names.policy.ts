import { describe, expect, test } from "bun:test";
import {
	ALLOWED,
	EXCLUDED,
	findRemoved,
	REMOVED,
	scan,
} from "./fixtures/removed-names";

// YEN 2.000 ships without the names in tests/fixtures/removed-names.ts. The
// manual, llms.txt, the other public pages and the internal documents describe
// what YEN has, so a removed name that returns to one of them fails here. Blog
// posts and release notes are history and are not scanned.

const PUBLIC_PAGES = [
	"README.md",
	"app/docs/docs-client.tsx",
	"app/home-client.tsx",
	"app/manifest.ts",
	"app/terms/terms-client.tsx",
	"components/docs/legal-privacy-content.tsx",
	"lib/seo.ts",
	"public/llms.txt",
	"public/skills.md",
];

const OWNER_DOCS = [
	"AGENTS.md",
	"_docs/00-docs-map.md",
	"_docs/01-architecture.md",
	"_docs/04-security.md",
	"_docs/05-infrastructure.md",
	"_docs/09-quality.md",
	"_docs/11-speech-to-text.md",
	"_docs/12-commands.md",
	"_docs/13-desktop-features.md",
	"_docs/14-file-browser.md",
	"scripts/00-scripts-readme.md",
	"yen-cli/00-core-readme.md",
];

describe("names YEN 2.000 removed", () => {
	const { files, hits } = scan();

	test("the scan reads every public page and owner document", () => {
		for (const path of [...PUBLIC_PAGES, ...OWNER_DOCS])
			expect(files, path).toContain(path);
		for (const path of EXCLUDED.keys()) expect(files).not.toContain(path);
	});

	test("each name is found when it returns to the manual or llms.txt", () => {
		const samples: [name: string, text: string][] = [
			["IDE commands", "Run `yen ide` here."],
			["IDE commands", "Run `yen agents` here."],
			["IDE commands", "Type yenwhy after a failure."],
			["IDE features", "The IDE Workflows chapter."],
			["browser preview", "Open a browser\n\t\tpreview."],
			["browser preview", "a native WebKit browser"],
			["browser preview", "<code>yen web open</code>"],
			["yen update", "Run `yen update`."],
			["lazygit", "Powered by lazygit"],
			["btop", "`btop` shows load"],
			["fastfetch", "`fastfetch` shows the Mac"],
			["other bundled tools", "with the bundled `fd`"],
			["first-run screens", "the onboarding window"],
			["first-run screens", "a welcome banner"],
			["Dock tile plug-in", "the Dock tile plug-in"],
			["custom app icon", "`macos-icon = custom`"],
		];
		expect(new Set(samples.map(([name]) => name))).toEqual(
			new Set(REMOVED.map(([name]) => name)),
		);
		for (const [name, sample] of samples)
			for (const path of ["app/docs/docs-client.tsx", "public/llms.txt"])
				expect(
					findRemoved(path, sample)
						.filter((hit) => !hit.allowed)
						.map((hit) => hit.name),
					`${path}: ${sample}`,
				).toContain(name);
	});

	test("no public page or internal document names one", () => {
		expect(
			hits
				.filter((hit) => !hit.allowed)
				.map((hit) => `${hit.path}: ${hit.name}: ${hit.context}`),
		).toEqual([]);
	});

	test("each allowed text still holds a name, and says why it may", () => {
		for (const entry of ALLOWED) {
			expect(entry.reason, entry.path).not.toBe("");
			expect(
				hits.some((hit) => hit.allowed === entry),
				`${entry.path}: ${entry.text}`,
			).toBe(true);
		}
	});
});
