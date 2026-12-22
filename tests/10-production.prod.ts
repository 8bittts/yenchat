/**
 * Live checks of https://yen.chat and the GitHub Release it points to: what only
 * the deployed site can show. Run with `bun run test:prod`.
 */

import { describe, expect, setDefaultTimeout, test } from "bun:test";
import {
	extractInlineScriptElements,
	hashInlineScript,
} from "../scripts/44-build-web-csp";

const PROD_URL = process.env.YEN_PROD_TEST_URL ?? "https://yen.chat";

// A cold fetch of a page of about 200 KB took up to 7 seconds, past Bun's 5-second default.
setDefaultTimeout(30_000);

const get = (path: string) =>
	fetch(new URL(path, PROD_URL), { redirect: "manual" });

/** A page whose policy lets each of its inline scripts run, and no other script. */
async function authorizedPage(path: string, status: number) {
	const response = await get(path);
	expect(response.status, path).toBe(status);
	const nonce = response.headers.get("x-nonce");
	const scriptSrc =
		(response.headers.get("content-security-policy") ?? "")
			.split("; ")
			.find((directive) => directive.startsWith("script-src ")) ?? "";
	expect(scriptSrc).toContain("'sha256-");
	expect(scriptSrc).not.toMatch(/unsafe-|yen-development-csp-nonce/);
	const html = await response.text();
	const scripts = extractInlineScriptElements(html);
	expect(scripts.length, path).toBeGreaterThan(0);
	expect(
		scripts
			.filter(
				({ attributes, body }) =>
					!(nonce && attributes.includes(`nonce="${nonce}"`)) &&
					!scriptSrc.includes(`'${hashInlineScript(body)}'`),
			)
			.map(({ body }) => body.trim().slice(0, 120)),
	).toEqual([]);
	return { html, nonce, scriptSrc };
}

describe("page policy", () => {
	test("a prerendered page is stable and authorized by exact hashes", async () => {
		const first = await authorizedPage("/terms", 200);
		const second = await authorizedPage("/terms", 200);
		expect(first.nonce).toBeNull();
		expect(first.scriptSrc).not.toContain("'nonce-");
		expect(second.html).toBe(first.html);
	});

	test("a missing page gets a fresh nonce on each request", async () => {
		const first = await authorizedPage("/yen-page-not-found", 404);
		const second = await authorizedPage("/yen-page-not-found", 404);
		expect(first.nonce).toBeTruthy();
		expect(first.scriptSrc).toContain(`'nonce-${first.nonce}'`);
		expect(second.nonce).toBeTruthy();
		expect(second.nonce).not.toBe(first.nonce);
	});

	// Vercel can normalize a path after the proxy has chosen its policy.
	test("an encoded path is redirected or refused before Vercel normalizes it", async () => {
		for (const alias of ["/%74erms", "/Terms"]) {
			const response = await get(`${alias}?source=csp-test`);
			expect(response.status, alias).toBe(308);
			expect(
				new URL(response.headers.get("location") ?? "", PROD_URL).href,
				alias,
			).toBe(new URL("/terms?source=csp-test", PROD_URL).href);
		}
		for (const path of ["/blog%2freleases", "/%2fterms", "/blog%5creleases"]) {
			const response = await get(path);
			expect(response.status, path).toBe(400);
			expect(response.headers.get("cache-control"), path).toBe("no-store");
		}
	});
});

describe("downloads", () => {
	test("/download, version.json and the update feed name one DMG, and GitHub serves all of it", async () => {
		const version = (await (await get("/stable/version.json")).json()) as {
			url: string;
			version: string;
		};
		expect(version.url).toStartWith(
			`https://github.com/8bittts/yenchat/releases/download/v${version.version}/`,
		);

		const download = await get("/download");
		expect(download.status).toBe(302);
		expect(download.headers.get("location")).toBe(version.url);
		expect(download.headers.get("set-cookie")).toBeNull();

		const feed = await (await get("/stable/appcast.xml")).text();
		const [, url, length] =
			/<enclosure\s+url="([^"]+\.dmg)"\s+length="(\d+)"/.exec(feed) ?? [];
		expect(url).toBe(version.url);

		const dmg = await fetch(version.url, { method: "HEAD" });
		expect(dmg.status).toBe(200);
		expect(dmg.headers.get("content-length")).toBe(length ?? "");
		expect(Number(length)).toBeGreaterThan(1_000_000);
	});
});

describe("public pages", () => {
	test("a retired page redirects permanently to the homepage and keeps its query", async () => {
		for (const path of [
			"/docs",
			"/library",
			"/alternatives/warp",
			"/whitepaper.pdf",
		]) {
			const response = await get(`${path}?ref=bookmark`);
			expect(response.status, path).toBe(308);
			expect(
				new URL(response.headers.get("location") ?? "", PROD_URL).href,
				path,
			).toBe(new URL("/?ref=bookmark", PROD_URL).href);
		}
	});

	test("the homepage holds the manual, and the files beside it are served as what they are", async () => {
		const home = await authorizedPage("/", 200);
		expect(home.html).toContain('id="guide"');
		expect(home.html).toContain('id="persistent-sessions"');
		for (const [path, type, text] of [
			["/llms.txt", "text/plain", "https://yen.chat/download"],
			["/robots.txt", "text/plain", "https://yen.chat/sitemap.xml"],
			["/sitemap.xml", "application/xml", "https://yen.chat/terms"],
			["/manifest.webmanifest", "application/manifest+json", "YEN"],
		] as const) {
			const response = await get(path);
			expect(response.status, path).toBe(200);
			expect(response.headers.get("content-type"), path).toStartWith(type);
			expect(await response.text(), path).toContain(text);
		}
	});
});
