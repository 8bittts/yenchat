import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { generateMetadata as issueMetadata } from "../app/blog/[slug]/page";
import { metadata as blogMetadata } from "../app/blog/page";
import { metadata as releaseNotesMetadata } from "../app/blog/releases/page";
import { HomeClient } from "../app/home-client";
import { metadata as homeMetadata } from "../app/page";
import robots from "../app/robots";
import sitemap from "../app/sitemap";
import { metadata as termsMetadata } from "../app/terms/page";
import blogSlugs from "../content/blog/slugs.json";
import { RETIRED_PAGES } from "../lib/http/retired-pages";
import { RELEASE_EXCLUDE } from "../lib/release-notes/release-notes-copy";
import { RELEASE_WEEKS } from "../lib/release-notes/release-notes-data";
import {
	PUBLIC_PAGE_SEO,
	SEO_DESCRIPTION_MAX_LENGTH,
	SEO_TITLE_MAX_LENGTH,
} from "../lib/seo";
import { proxy } from "../proxy";
import version from "../public/stable/version.json";

describe("public SEO guardrails", () => {
	test("each indexable page has its own title, description, canonical address, social cards and robots", async () => {
		const issue = blogSlugs.weeks[0] ?? "";
		const pages = [
			["https://yen.chat", homeMetadata],
			["https://yen.chat/terms", termsMetadata],
			["https://blog.yen.chat/", blogMetadata],
			["https://blog.yen.chat/releases", releaseNotesMetadata],
			[
				`https://blog.yen.chat/${issue}`,
				await issueMetadata({ params: Promise.resolve({ slug: issue }) }),
			],
		] as const;
		for (const [url, metadata] of pages) {
			const { title, description, openGraph, twitter } = metadata;
			expect(metadata.alternates?.canonical, url).toBe(url);
			expect(metadata.robots, url).toMatchObject({ index: true, follow: true });
			expect(openGraph, url).toMatchObject({ url, description });
			expect(twitter?.description, url).toBe(description);
			expect({ absolute: openGraph?.title }, url).toEqual(title as never);
			expect(twitter?.title, url).toBe(openGraph?.title);
			expect(openGraph?.images, url).toHaveLength(1);
			expect(twitter?.images, url).toEqual(openGraph?.images);
		}
		for (const key of ["title", "description"] as const)
			expect(
				new Set(pages.map(([, page]) => JSON.stringify(page[key]))).size,
			).toBe(pages.length);
	});

	test("the home and terms titles and descriptions fit a search result", () => {
		for (const { title, description, url } of Object.values(PUBLIC_PAGE_SEO)) {
			expect(title.length, url).toBeLessThanOrEqual(SEO_TITLE_MAX_LENGTH);
			expect(description.length, url).toBeLessThanOrEqual(
				SEO_DESCRIPTION_MAX_LENGTH,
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

	test("llms.txt links the main pages, and each YEN address in it reaches a page or a section", () => {
		const text = readFileSync(
			join(import.meta.dir, "../public/llms.txt"),
			"utf8",
		);
		const links = [
			...text.matchAll(/https:\/\/(?:[a-z]+\.)?yen\.chat[^\s)`]*/g),
		].map(([link]) => link);
		for (const page of ["/", "/#guide", "/download", "/terms"])
			expect(links).toContain(`https://yen.chat${page}`);
		expect(links).toContain("https://blog.yen.chat/");
		const home = renderToStaticMarkup(
			createElement(HomeClient, { version: version.version }),
		);
		for (const link of links) {
			const { hash, pathname } = new URL(link);
			const response = proxy(new NextRequest(link));
			expect(response.status, link).toBe(200);
			// The proxy gives a nonce to an address no page was prerendered for.
			if (pathname !== "/download")
				expect(response.headers.get("x-nonce"), link).toBeNull();
			if (hash) expect(home, link).toContain(` id="${hash.slice(1)}"`);
		}
	});

	test("the sitemap lists the two public pages", () => {
		expect(sitemap().map((entry) => entry.url)).toEqual([
			"https://yen.chat",
			"https://yen.chat/terms",
		]);
	});

	test("the release notes hold the current build, or a reason to leave it out", () => {
		const shown = RELEASE_WEEKS.some((week) =>
			week.versions.some((build) => build.version === version.version),
		);
		expect(shown).toBe(!Object.hasOwn(RELEASE_EXCLUDE, version.version));
	});

	test("no weekly story shouts, or names the engine or a feature of the account era", () => {
		expect(RELEASE_WEEKS.length).toBeGreaterThan(20);
		expect(
			RELEASE_WEEKS.filter(({ summary }) =>
				/!|\b(ghostty|(?<!yen\.)chat|mail|email|gmail|calendar|messaging|inbox|weather)\b/i.test(
					summary,
				),
			).map((week) => week.iso),
		).toEqual([]);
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
	test("each address that a released app opens reaches the page it means", () => {
		for (const [path, target] of [
			["/docs/config", "https://yen.chat/#guide"],
			["/docs/config/reference", "https://yen.chat/#guide"],
			["/docs/install/release-notes/1-0-313", "https://blog.yen.chat/releases"],
			["/docs/install/release-notes/2-0-0", "https://blog.yen.chat/releases"],
			["/docs/install/release-notes/", null],
			["/docs/install/release-notes/1-0-313/more", null],
			["/docs/config/unknown", null],
		] as const) {
			const response = proxy(new NextRequest(`https://yen.chat${path}`));
			expect(response.headers.get("location"), path).toBe(target);
			if (target) expect(response.status, path).toBe(308);
		}
	});
});
