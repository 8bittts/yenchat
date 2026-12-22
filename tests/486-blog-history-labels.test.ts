import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import BlogWeekPage from "@/app/blog/[slug]/page";
import { GET } from "@/app/blog/feed/route";
import HISTORY from "@/content/blog/history.json";
import { getBlogPosts, getHistoryLabel } from "@/lib/blog";
import { getBlogWeekForPost } from "@/lib/blog-weeks";
import { findRemoved } from "./fixtures/removed-names";

// A note about a feature YEN 2.000 does not have stays online unchanged, under
// a label that says it describes an earlier version.

const posts = getBlogPosts();

/** Notes that name a removed thing only on the way to another subject. */
const PASSING = new Map([
	["happy", "a Settings note that lists a section it no longer has"],
	["tunes", "a music note that links a YouTube channel"],
	["why-do-you-highlight-text-in-a-terminal", "names lazygit as any TUI"],
]);

function removedNames(post: (typeof posts)[number]): string[] {
	const text = `${post.title} ${post.subtitle} ${post.html.replace(/<[^>]+>/g, " ")}`;
	return findRemoved(post.slug, text, [])
		.map((hit) => hit.name)
		.filter((name) => name !== "IDE features");
}

describe("notes about features of an earlier version", () => {
	test("every note about a removed feature has a label", () => {
		const naming = posts.filter((post) => removedNames(post).length > 0);
		expect(naming.length).toBeGreaterThan(10);
		expect(
			naming
				.filter((post) => !(PASSING.has(post.slug) || getHistoryLabel(post)))
				.map((post) => `${post.slug}: ${removedNames(post).join(", ")}`),
		).toEqual([]);
	});

	test("the IDE notes and the removed apps have a label", () => {
		for (const slug of [
			"ide",
			"ide2",
			"ide3",
			"v1",
			"browser",
			"a-community-chat-inside-a-terminal",
			"calendar-in-your-terminal-emulator",
			"email-is-now-in-your-terminal",
			"weather-without-friction-in-your",
		]) {
			const post = posts.find((other) => other.slug === slug);
			expect(post, slug).toBeDefined();
			expect(post && getHistoryLabel(post), slug).toMatch(
				/^History: this note describes an earlier version of YEN\. YEN 2\.000 does not have .+\.$/,
			);
		}
	});

	test("a note whose instructions no longer work has a label", () => {
		for (const [slug, missing] of [
			["450-themes-for-your-terminal", "theme"],
			["an-easily-customizable-terminal-yes", "theme"],
			["a-terminal-that-remembers-your-layout", "Save Layout as Default"],
			["context-rich-notifications-for-your", "chat"],
			["platform", "60-second"],
			["quiet", "volume"],
			["room-for-the-terminal", "pane icons"],
			["talk-to-your-terminal-without-ai", "Apple's servers"],
			["wallpaper", "tab"],
			["your-terminals-settings-got-a-quiet", "search"],
		] as const) {
			const post = posts.find((other) => other.slug === slug);
			expect(post, slug).toBeDefined();
			expect(post && getHistoryLabel(post), slug).toContain(missing);
		}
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
			const week = getBlogWeekForPost(post);
			expect(week, post.slug).not.toBeNull();
			const page = renderToStaticMarkup(
				await BlogWeekPage({
					params: Promise.resolve({ slug: week?.slug ?? "" }),
				}),
			);
			const article = page.slice(page.indexOf(`<article id="${post.slug}"`));
			const body = article.indexOf('class="blog-prose"');
			expect(article.indexOf(label), post.slug).toBeGreaterThan(0);
			expect(article.indexOf(label), post.slug).toBeLessThan(body);
			expect(feed.split(`id="${post.slug}"`)[1], post.slug).toContain(label);
		}
	});

	test("a note about something YEN still has gets no label", () => {
		for (const slug of ["your-terminal-has-a-scratchpad-now", "paste"]) {
			const post = posts.find((other) => other.slug === slug);
			expect(post, slug).toBeDefined();
			expect(post && getHistoryLabel(post), slug).toBeNull();
		}
	});
});
