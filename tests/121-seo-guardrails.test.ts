import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { metadata as releaseNotesMetadata } from "../app/blog/releases/page";
import robots from "../app/robots";
import sitemap from "../app/sitemap";
import { RETIRED_PAGES } from "../lib/http/retired-pages";
import { RELEASE_EXCLUDE } from "../lib/release-notes/release-notes-copy";
import {
	buildPublicPageMetadata,
	PUBLIC_PAGE_SEO,
	SEO_DESCRIPTION_MAX_LENGTH,
	SEO_TITLE_MAX_LENGTH,
} from "../lib/seo";
import { proxy } from "../proxy";

describe("public SEO guardrails", () => {
	test("public page titles and descriptions stay concise and canonical", () => {
		const titles = new Set<string>();
		const descriptions = new Set<string>();
		for (const [page, metadata] of Object.entries(PUBLIC_PAGE_SEO)) {
			expect(metadata.title.length, `${page} title`).toBeLessThanOrEqual(
				SEO_TITLE_MAX_LENGTH,
			);
			expect(
				metadata.description.length,
				`${page} description`,
			).toBeLessThanOrEqual(SEO_DESCRIPTION_MAX_LENGTH);
			expect(metadata.url).toMatch(/^https:\/\/yen\.chat(\/|$)/);
			expect(metadata.url).not.toContain("www.");
			expect(titles.has(metadata.title), `${page} title uniqueness`).toBe(
				false,
			);
			expect(
				descriptions.has(metadata.description),
				`${page} description uniqueness`,
			).toBe(false);
			titles.add(metadata.title);
			descriptions.add(metadata.description);

			const pageMetadata = buildPublicPageMetadata(metadata);
			expect(pageMetadata.alternates?.canonical, page).toBe(metadata.url);
			expect(pageMetadata.openGraph?.title, page).toBe(metadata.title);
			expect(pageMetadata.openGraph?.description, page).toBe(
				metadata.description,
			);
			expect(pageMetadata.openGraph?.url, page).toBe(metadata.url);
			expect(pageMetadata.twitter?.title, page).toBe(metadata.title);
			expect(pageMetadata.twitter?.description, page).toBe(
				metadata.description,
			);
		}
	});

	test("robots.txt lets redirect/noindex routes resolve while blocking release artifacts", () => {
		const config = robots();
		expect(config.sitemap).toBe("https://yen.chat/sitemap.xml");
		expect("host" in config).toBe(false);

		const rules = Array.isArray(config.rules) ? config.rules : [config.rules];
		for (const rule of rules) {
			const disallow = Array.isArray(rule.disallow)
				? rule.disallow
				: [rule.disallow].filter(Boolean);
			// No trailing slash so bare /api and /stable (which 404) are also blocked.
			expect(disallow).toContain("/api");
			expect(disallow).toContain("/stable");
			expect(disallow).not.toContain("/download");
			expect(disallow).not.toContain("/cookies");
		}
	});

	test("llms.txt starts with concise Markdown links for agent discovery", () => {
		const llmsText = readFileSync(
			join(process.cwd(), "public", "llms.txt"),
			"utf8",
		);
		const firstScreen = llmsText.split("\n").slice(0, 24).join("\n");

		expect(firstScreen).toContain("[YEN website](https://yen.chat/)");
		expect(firstScreen).toContain("[Documentation](https://yen.chat/#guide)");
		expect(firstScreen).toContain("[Download](https://yen.chat/download)");
		expect(firstScreen).toContain("[Terms & Privacy](https://yen.chat/terms)");
		expect(firstScreen).toContain("[Blog](https://blog.yen.chat/)");
		expect(firstScreen).toContain("[Contact](https://twitter.com/yenFTW)");

		for (const path of RETIRED_PAGES) {
			expect(llmsText, path).not.toContain(`https://yen.chat${path}`);
		}
	});

	test("the sitemap lists the two public pages", () => {
		expect(sitemap().map((entry) => entry.url)).toEqual([
			"https://yen.chat",
			"https://yen.chat/terms",
		]);
	});

	test("the release notes page has its own metadata, and each GitHub Release links it", () => {
		const url = "https://blog.yen.chat/releases";
		expect(releaseNotesMetadata.alternates?.canonical).toBe(url);
		expect(releaseNotesMetadata.openGraph?.url).toBe(url);
		expect(releaseNotesMetadata.openGraph?.title).toContain("Release Notes");
		expect(releaseNotesMetadata.twitter?.title).toContain("Release Notes");
		expect(releaseNotesMetadata.robots).toMatchObject({
			follow: true,
			index: true,
		});
		expect(
			readFileSync(
				join(process.cwd(), "scripts/lib/finalize-build-phases/07-upload.sh"),
				"utf8",
			),
		).toContain(`"Release notes: ${url}"`);
	});

	test("week-grouped release history covers the current build and holds public-copy guardrails", () => {
		// blog.yen.chat/releases renders the generated, week-grouped dataset — that
		// file (not the page) is where the real changelog copy lives, so the
		// guardrails must scan it. See scripts/gen-release-notes.ts and
		// _docs/10-gtm.md → "Release Notes".
		const dataSource = readFileSync(
			join(process.cwd(), "lib", "release-notes", "release-notes-data.ts"),
			"utf8",
		);
		const currentVersion = JSON.parse(
			readFileSync(
				join(process.cwd(), "public", "stable", "version.json"),
				"utf8",
			),
		).version as string;

		// The newest shipped build appears in the changelog unless
		// release-notes-copy.ts excludes it with a reason: exactly one holds.
		expect(dataSource.includes(`"${currentVersion}"`)).toBe(
			!Object.hasOwn(RELEASE_EXCLUDE, currentVersion),
		);

		// [HARD REQUIREMENT] no upstream terminal-engine name in public copy.
		expect(dataSource).not.toMatch(/\bGhostty\b/i);
		// Retired runtimes/eras must not surface as current features (GTM rule):
		// chat/mail/calendar plus the mail-era (email/gmail) and weather runtimes.
		expect(dataSource).not.toMatch(
			/\b(chat|mail|email|gmail|calendar|messaging|inbox|weather)\b/i,
		);
		// Every public summary is one weekly story, not one bullet per build.
		// The week count grows. The build count must stay several times larger,
		// so a per-build inventory still fails after the history passes any fixed cap.
		const shippedVersions = dataSource.match(
			/"shippedOn": "\d{4}-\d{2}-\d{2}"/g,
		);
		expect(shippedVersions?.length).toBeGreaterThan(300);
		const summaries = [
			...dataSource.matchAll(/"summary": "((?:[^"\\]|\\.)*)"/g),
		].map((m) => m[1] ?? "");
		expect(summaries.length).toBeGreaterThan(20);
		expect((shippedVersions?.length ?? 0) / summaries.length).toBeGreaterThan(
			4,
		);
		expect(summaries.every((summary) => !summary.includes("!"))).toBe(true);
	});

	test("each retired URL redirects with its query intact and unknown slugs stay unknown", () => {
		for (const path of [
			...RETIRED_PAGES,
			"/Whitepaper.pdf",
			"/whitepaper%2Epdf",
		]) {
			const response = proxy(
				new NextRequest(`https://yen.chat${path}?ref=bookmark`),
			);
			expect(response.status, path).toBe(308);
			expect(response.headers.get("location"), path).toBe(
				"https://yen.chat/?ref=bookmark",
			);
		}
		expect(
			proxy(
				new NextRequest("https://yen.chat/alternatives/missing-bookmark"),
			).headers.get("location"),
		).toBeNull();
	});
	test("www host redirects permanently to the apex canonical host", () => {
		const response = proxy({
			headers: new Headers({ host: "www.yen.chat" }),
			nextUrl: new URL("https://www.yen.chat/docs?ref=seo"),
			url: "https://www.yen.chat/docs?ref=seo",
		} as never);

		expect(response.status).toBe(308);
		expect(response.headers.get("location")).toBe(
			"https://yen.chat/docs?ref=seo",
		);
	});
});
