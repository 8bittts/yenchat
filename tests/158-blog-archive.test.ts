import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import BlogWeekPage from "@/app/blog/[slug]/page";
import { GET } from "@/app/blog/feed/route";
import { HomeClient } from "@/app/home-client";
import HISTORY from "@/content/blog/history.json";
import BLOG_SLUGS from "@/content/blog/slugs.json";
import WEEK_COPY from "@/content/blog/weeks.json";
import { getBlogPosts, getHistoryLabel } from "@/lib/blog";
import { getArchiveByMonth, releaseWeekBuilds } from "@/lib/blog-archive";
import {
	blogNoteHref,
	getAdjacentBlogWeeks,
	getBlogWeekForPost,
	getBlogWeeks,
	mondayOf,
	postDay,
	weekLabel,
} from "@/lib/blog-weeks";
import { routeBlogHostPath } from "@/lib/http/blog-host";
import { RETIRED_PAGES } from "@/lib/http/retired-pages";
import { RELEASE_WEEKS } from "@/lib/release-notes/release-notes-data";
import { version } from "@/public/stable/version.json";
import { blogSlugIndex } from "@/scripts/gen-blog-slugs";
import { findRemoved } from "./fixtures/removed-names";

// The Substack export of blog.yen.chat held 53 published posts; every one must stay on the blog.
const ARCHIVED_POST_COUNT = 53;
/** Public path of the post media in `public/blog-media/`. */
const BLOG_MEDIA_PATH = "/blog-media/";

const posts = getBlogPosts();
const weeks = getBlogWeeks();

function attributeValues(
	html: string,
	attribute: "href" | "src" | "srcset",
): string[] {
	return [...html.matchAll(new RegExp(`\\s${attribute}="([^"]*)"`, "g"))].map(
		(match) => match[1] ?? "",
	);
}

describe("blog.yen.chat archive", () => {
	test("keeps every published Substack post as a creator note, and the proxy slug index is current", () => {
		const imported = posts.filter((post) => /^\d+$/.test(post.postId));
		expect(imported).toHaveLength(ARCHIVED_POST_COUNT);
		// Substack posts are the creator's own; a post written for the site is
		// marked by who wrote it, never guessed from its id.
		for (const post of imported) expect(post.author).toBe("creator");
		for (const post of posts) {
			expect(post.author === "creator" || post.author === "agent").toBe(true);
		}
		expect(new Set(posts.map((post) => post.postId)).size).toBe(posts.length);
		const files = readdirSync("content/blog/posts").map((name) =>
			name.replace(/\.json$/, ""),
		);
		expect(files.sort()).toEqual(posts.map((post) => post.slug).sort());
		// bun scripts/gen-blog-slugs.ts rewrites the index proxy.ts bundles.
		expect(BLOG_SLUGS as ReturnType<typeof blogSlugIndex>).toEqual(
			blogSlugIndex(),
		);
	});

	test("gives every post a URL-safe slug, a title, and a valid date, newest first", () => {
		for (const post of posts) {
			expect(post.slug).toMatch(/^[a-z0-9][a-z0-9-]*$/);
			expect(post.title.length).toBeGreaterThan(0);
			expect(Number.isNaN(Date.parse(post.publishedAt))).toBe(false);
		}
		const dates = posts.map((post) => post.publishedAt);
		expect(dates).toEqual([...dates].sort().reverse());
	});

	test("serves post media only from public/blog-media or YouTube, and every file exists", () => {
		const offHost = posts.flatMap((post) => {
			const sources = [
				...attributeValues(post.html, "src"),
				...attributeValues(post.html, "srcset").flatMap((set) =>
					set.split(", ").map((entry) => entry.split(" ")[0] ?? ""),
				),
			];
			return sources
				.filter(
					(src) =>
						!src.startsWith(BLOG_MEDIA_PATH) &&
						!src.startsWith("https://www.youtube-nocookie.com/embed/"),
				)
				.map((src) => `${post.slug}: ${src}`);
		});
		expect(offHost).toEqual([]);
		const missing = posts.flatMap((post) =>
			attributeValues(post.html, "src")
				.filter((src) => src.startsWith(BLOG_MEDIA_PATH))
				.filter((src) => !existsSync(path.join("public", src)))
				.map((src) => `${post.slug}: ${src}`),
		);
		expect(missing).toEqual([]);
		for (const post of posts) {
			if (post.coverImage)
				expect(post.coverImage.src.startsWith(BLOG_MEDIA_PATH)).toBe(true);
		}
	});

	test("gives every image its size, so the text below it does not jump", () => {
		const unsized = posts.flatMap((post) =>
			[...post.html.matchAll(/<img\b[^>]*>/g)]
				.filter(([img]) => !/ width="\d+" height="\d+"/.test(img))
				.map(([img]) => `${post.slug}: ${img}`),
		);
		expect(unsized).toEqual([]);
	});

	test("leaves no Substack link, and every internal note link reaches a published issue", () => {
		const problems = posts.flatMap((post) =>
			attributeValues(post.html, "href")
				.filter((href) => {
					if (/substack\.com|blog\.yen\.chat\/p\//i.test(href)) return true;
					if (!href.startsWith("/") || href === "/") return false;
					if (href.startsWith(BLOG_MEDIA_PATH)) return false;
					const target = posts.find((other) => `/${other.slug}` === href);
					return !target || !blogNoteHref(target);
				})
				.map((href) => `${post.slug}: ${href}`),
		);
		expect(problems).toEqual([]);
	});

	test("every link to yen.chat or to a YEN repository reaches something that exists", () => {
		const home = renderToStaticMarkup(createElement(HomeClient, { version }));
		const dead = posts.flatMap((post) =>
			attributeValues(post.html, "href")
				.filter((href) => {
					if (href.startsWith("https://github.com/8bittts/"))
						return href !== "https://github.com/8bittts/yenchat";
					if (!/^https:\/\/yen\.chat(?:[/#]|$)/.test(href)) return false;
					const { hash, pathname } = new URL(href);
					return (
						(RETIRED_PAGES as readonly string[]).includes(pathname) ||
						(hash !== "" && !home.includes(` id="${hash.slice(1)}"`))
					);
				})
				.map((href) => `${post.slug}: ${href}`),
		);
		expect(dead).toEqual([]);
	});

	test("keeps post HTML inside the sanitized subset", () => {
		for (const post of posts) {
			expect(post.html.length).toBeGreaterThan(0);
			expect(post.html).not.toMatch(
				/<(script|style|form|input|button|svg|picture|source)\b/i,
			);
			expect(post.html).not.toMatch(/\son[a-z]+=/i);
		}
	});

	test("publishes one issue per week, on that week's Friday, newest first", () => {
		expect(weeks.length).toBe(WEEK_COPY.length);
		expect(new Set(weeks.map((week) => week.week)).size).toBe(weeks.length);
		for (const week of weeks) {
			const friday = new Date(`${week.slug}T00:00:00Z`);
			expect(friday.getUTCDay(), week.slug).toBe(5);
			expect(mondayOf(week.slug)).toBe(week.week);
			expect(week.publishedAt.slice(0, 10)).toBe(week.slug);
			if (week.release) expect(week.label).toBe(week.release.label);
			else expect(week.label).toBe(weekLabel(week.week));
		}
		const slugs = weeks.map((week) => week.slug);
		expect(slugs).toEqual([...slugs].sort().reverse());
	});

	test("every release week and every note belongs to exactly one published issue", () => {
		// Weeks whose Friday has not come yet are still open; everything older is published.
		const newest = weeks[0]?.week ?? "";
		for (const release of RELEASE_WEEKS) {
			if (release.iso > newest) continue;
			expect(
				weeks.filter((week) => week.release === release),
				release.iso,
			).toHaveLength(1);
		}
		for (const post of posts) {
			if (mondayOf(postDay(post)) > newest) continue;
			const holders = weeks.filter(
				(week) => week.notes.includes(post) || week.features.includes(post),
			);
			expect(holders, post.slug).toHaveLength(1);
			expect(holders[0]?.week).toBe(mondayOf(postDay(post)));
		}
	});

	test("an issue names the one build of its week, or the first and the last", async () => {
		for (const [versions, words] of [
			[["1.221"], "The build that week, v1.221 ↗"],
			[
				["1.313", "1.300", "1.299"],
				"Every build that week, v1.299 to v1.313 ↗",
			],
		] as const) {
			const builds = versions.map((version) => ({ version, shippedOn: "" }));
			expect(
				releaseWeekBuilds({ latestVersion: versions[0], versions: builds }),
			).toBe(words);
		}
		const page = async (slug: string) =>
			renderToStaticMarkup(
				await BlogWeekPage({ params: Promise.resolve({ slug }) }),
			);
		const single = weeks.find((week) => week.release?.versions.length === 1);
		expect(await page(single?.slug ?? "")).toContain(
			`The build that week, v${single?.release?.latestVersion} ↗`,
		);
	});

	test("a week with a creator note is a personal issue led by that note; any other week is an update", () => {
		for (const week of weeks) {
			const creator = week.notes.filter((post) => post.author === "creator");
			expect(creator).toEqual(week.notes);
			expect(week.features.every((post) => post.author === "agent")).toBe(true);
			if (week.notes.length > 0) {
				expect(week.kind, week.slug).toBe("personal");
				expect(week.title).toBe(week.notes[0]?.title ?? "");
			} else {
				expect(week.kind, week.slug).toBe("update");
			}
		}
		// The two notes written for the site in November are agent feature notes.
		const november = weeks.find((week) => week.slug === "2026-11-20");
		expect(november?.kind).toBe("update");
		expect(november?.features.map((post) => post.slug).sort()).toEqual([
			"agent-plans-in-the-menu-bar",
			"room-for-the-terminal",
		]);
	});

	test("every issue has its own social image on disk", () => {
		for (const week of weeks) {
			expect(existsSync(path.join("public", week.image.src)), week.slug).toBe(
				true,
			);
			expect(week.imageAlt.length).toBeGreaterThan(0);
		}
	});

	test("the old address of every note redirects into its issue", () => {
		for (const post of posts) {
			const href = blogNoteHref(post);
			expect(href, post.slug).toMatch(new RegExp(`^/[0-9-]+#${post.slug}$`));
			expect(routeBlogHostPath(`/${post.slug}`), post.slug).toEqual({
				kind: "redirect",
				url: `https://blog.yen.chat${href}`,
			});
		}
	});

	test("links neighbor issues", () => {
		const [first, second, third] = weeks;
		if (!first || !second || !third) throw new Error("archive too small");
		expect(getAdjacentBlogWeeks(second.slug)).toEqual({
			newer: first,
			older: third,
		});
		expect(getAdjacentBlogWeeks(first.slug).newer).toBeNull();
	});

	test("no issue or note slug collides with a blog page route", () => {
		for (const reserved of ["releases", "feed", "sitemap.xml", "robots.txt"]) {
			expect(BLOG_SLUGS.weeks).not.toContain(reserved);
			expect(Object.keys(BLOG_SLUGS.notes)).not.toContain(reserved);
		}
	});

	test("the index groups every issue once by the month of its Friday", () => {
		const months = getArchiveByMonth();
		const listed = months.flatMap((month) =>
			month.weeks.map((week) => week.slug),
		);
		expect(listed).toEqual(weeks.map((week) => week.slug));
		expect(new Set(months.map((month) => month.id)).size).toBe(months.length);
		for (const month of months) {
			for (const week of month.weeks) {
				expect(week.slug.slice(0, 7)).toBe(
					new Date(`${month.label} 1 UTC`).toISOString().slice(0, 7),
				);
			}
		}
	});
});

// A note about a feature YEN 2.000 does not have stays online unchanged, under
// a label that says it describes an earlier version.
describe("notes about features of an earlier version", () => {
	/** Notes that name a removed thing only on the way to another subject. */
	const PASSING = new Map([
		["happy", "a Settings note that lists a section it no longer has"],
		["why-do-you-highlight-text-in-a-terminal", "names lazygit as any TUI"],
	]);

	test("every note about a removed feature has a label", () => {
		const removedNames = (post: (typeof posts)[number]) =>
			findRemoved(
				post.slug,
				`${post.title} ${post.subtitle} ${post.html.replace(/<[^>]+>/g, " ")}`,
				[],
			)
				.map((hit) => hit.name)
				// Notes use IDE for other editors too.
				.filter((name) => name !== "IDE features");
		const naming = posts.filter((post) => removedNames(post).length > 0);
		expect(naming.length).toBeGreaterThan(10);
		expect(
			naming
				.filter((post) => !(PASSING.has(post.slug) || getHistoryLabel(post)))
				.map((post) => `${post.slug}: ${removedNames(post).join(", ")}`),
		).toEqual([]);
	});

	test("an update notice names no removed feature as one YEN still has", () => {
		const notices = posts.flatMap((post) =>
			[...post.html.matchAll(/<p><strong>Update for YEN .*?<\/p>/gs)].map(
				(match) => ({
					slug: post.slug,
					text: match[0].replace(/<[^>]+>/g, ""),
				}),
			),
		);
		expect(notices.length).toBeGreaterThan(3);
		expect(
			notices.flatMap(({ slug, text }) =>
				text
					.split(/(?<=[.;])\s+/)
					.filter((part) => !/no longer|removed/.test(part))
					.filter((part) => findRemoved(slug, part, []).length > 0)
					.map((part) => `${slug}: ${part}`),
			),
		).toEqual([]);
	});

	test("a note that names a border command YEN does not have carries a label", () => {
		const catalog = readFileSync(
			"yen-terminal/overlays/macos/Sources/Features/Command Palette/TerminalCommandPaletteCatalog.swift",
			"utf8",
		);
		const named = posts.flatMap((post) =>
			[...post.html.matchAll(/Window Border: [A-Z][A-Za-z ]+/g)].map(
				([title]) => ({ post, title }),
			),
		);
		expect(named.length).toBeGreaterThan(3);
		expect(
			named
				.filter(({ title }) => !catalog.includes(`"${title}"`))
				.filter(({ post }) => !getHistoryLabel(post))
				.map(({ post, title }) => `${post.slug}: ${title}`),
		).toEqual([]);
	});

	test("the issue and the feed show each label once, above the note", async () => {
		const feed = await GET().text();
		const labelled = posts.filter((post) => getHistoryLabel(post));
		expect(labelled.length).toBeGreaterThan(10);
		expect(labelled.map((post) => post.slug).sort()).toEqual(
			Object.keys(HISTORY).sort(),
		);
		for (const post of labelled) {
			const label = getHistoryLabel(post) ?? "";
			expect(label, post.slug).toMatch(
				/^History: this note describes an earlier version of YEN\. YEN 2\.000 does not have .+\.$/,
			);
			const week = getBlogWeekForPost(post);
			expect(week, post.slug).not.toBeNull();
			const page = renderToStaticMarkup(
				await BlogWeekPage({
					params: Promise.resolve({ slug: week?.slug ?? "" }),
				}),
			);
			// The issue page's shell links to yen.chat, not to the blog host.
			expect(page, post.slug).toContain('href="https://yen.chat/#guide"');
			const article = page.slice(page.indexOf(`<article id="${post.slug}"`));
			const body = article.indexOf('class="blog-prose"');
			expect(article.indexOf(label), post.slug).toBeGreaterThan(0);
			expect(article.indexOf(label), post.slug).toBeLessThan(body);
			expect(feed.split(`id="${post.slug}"`)[1], post.slug).toContain(label);
		}
	});
});
