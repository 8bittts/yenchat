import { describe, expect, spyOn, test } from "bun:test";
import { NextRequest } from "next/server";
import { GET, resolveDownloadRedirectTarget } from "../app/download/route";
import {
	ERROR_INLINE_SCRIPT_HASHES,
	STATIC_INLINE_SCRIPT_HASHES,
} from "../lib/csp/generated-inline-script-hashes";
import { buildCSP } from "../lib/csp/policy";
import { proxy } from "../proxy";
import manifest from "../public/stable/version.json";

const DMG =
	"https://github.com/8bittts/yenchat/releases/download/v0.990/yen-0990.dmg";

/** The proxy's answer to a request whose Host header names the same host. */
function visit(url: string, headers: Record<string, string> = {}) {
	const { host } = new URL(url);
	return proxy(new NextRequest(url, { headers: { host, ...headers } }));
}

const cspOf = (response: Response) =>
	response.headers.get("content-security-policy");

describe("/download", () => {
	test("redirects to the DMG version.json names, uncached, unindexed and unrecorded", async () => {
		const fetched = spyOn(globalThis, "fetch").mockImplementation((() => {
			throw new Error("the route sent a request");
		}) as never);
		try {
			const response = await GET(new NextRequest("https://yen.chat/download"));
			expect(response.status).toBe(302);
			expect(response.headers.get("location")).toBe(manifest.url);
			expect(response.headers.get("cache-control")).toBe("no-store");
			expect(response.headers.get("x-robots-tag")).toStartWith("noindex");
			expect(fetched).not.toHaveBeenCalled();
		} finally {
			fetched.mockRestore();
		}
	});

	test("answers a prefetch with an empty response", async () => {
		for (const [name, value] of [
			["next-router-prefetch", "1"],
			["purpose", "prefetch"],
			["sec-purpose", "prefetch;prerender"],
		] as const) {
			const response = await GET(
				new NextRequest("https://yen.chat/download", {
					headers: { [name]: value },
				}),
			);
			expect(response.status, name).toBe(204);
			expect(response.headers.get("cache-control"), name).toBe("no-store");
		}
	});

	test("accepts only a DMG of YEN's own GitHub Releases", () => {
		expect(resolveDownloadRedirectTarget(DMG)).toBe(DMG);
		for (const refused of [
			`${DMG}?token=123`,
			`${DMG}#part`,
			DMG.replace("https://", "https://user:pass@"),
			DMG.replace("https:", "http:"),
			DMG.replace("github.com", "example.com"),
			DMG.replace("8bittts", "someone-else"),
			DMG.replace(".dmg", ".zip"),
			DMG.replace("/v0.990/", "/../../../../other/repo/"),
			"https://github.com/8bittts/yenchat/archive/refs/heads/main.zip",
			"javascript:alert(1)",
			"",
			undefined,
		]) {
			expect(resolveDownloadRedirectTarget(refused), `${refused}`).toBeNull();
		}
	});
});

describe("proxy", () => {
	test("a page that is not prerendered gets a fresh nonce, in the response and the request", () => {
		const nonces = new Set<string>();
		// /stables shares only its first letters with the bypassed /stable.
		for (const path of ["/yen-page-not-found", "/stables", "/stables"]) {
			const response = visit(`https://yen.chat${path}`);
			const nonce = response.headers.get("x-nonce") ?? "";
			expect(nonce.length, path).toBeGreaterThan(16);
			nonces.add(nonce);
			expect(cspOf(response), path).toContain(
				`script-src 'self' 'nonce-${nonce}'`,
			);
			expect(
				response.headers.get("x-middleware-request-content-security-policy"),
				path,
			).toBe(cspOf(response));
		}
		expect(nonces.size).toBe(3);
	});

	test("a prerendered page gets its exact script hashes and no nonce", () => {
		const hashes = STATIC_INLINE_SCRIPT_HASHES["/terms"] ?? [];
		expect(hashes.length).toBeGreaterThan(0);
		const response = visit("https://yen.chat/terms");
		expect(response.headers.get("x-nonce")).toBeNull();
		expect(cspOf(response)).toBe(
			buildCSP(undefined, [...hashes, ...ERROR_INLINE_SCRIPT_HASHES]),
		);
		expect(
			response.headers.get("x-middleware-request-content-security-policy"),
		).toBe(cspOf(response));
	});

	test("an encoded or uppercase address redirects to the prerendered page", () => {
		for (const alias of ["/%74erms", "/Terms"]) {
			const response = visit(`https://yen.chat${alias}?source=csp-test`);
			expect(response.status, alias).toBe(308);
			expect(response.headers.get("location"), alias).toBe(
				"https://yen.chat/terms?source=csp-test",
			);
		}
	});

	test("an encoded path separator is refused", () => {
		for (const path of [
			"/blog%2freleases",
			"/%2Fterms",
			"/terms%2f",
			"/blog%5creleases",
		]) {
			const response = visit(`https://yen.chat${path}`);
			expect(response.status, path).toBe(400);
			expect(response.headers.get("cache-control"), path).toBe("no-store");
		}
	});

	test("static files pass without a page policy", () => {
		for (const path of [
			"/_next/static/chunk.js",
			"/robots.txt",
			"/stable/version.json",
		]) {
			const response = visit(`https://yen.chat${path}`);
			expect(response.status, path).toBe(200);
			expect(cspOf(response), path).toBeNull();
			expect(response.headers.get("x-nonce"), path).toBeNull();
		}
	});

	test("a host header that names another host is refused; case, port and a proxy list are not", () => {
		for (const [headers, status] of [
			[{ host: "evil.example" }, 400],
			[{ "x-forwarded-host": "docs.yen.chat" }, 400],
			[{ host: "YEN.CHAT:443" }, 200],
			[{ "x-forwarded-host": "yen.chat, edge.example" }, 200],
		] as const) {
			const response = visit("https://yen.chat/terms", { ...headers });
			expect(response.status, JSON.stringify(headers)).toBe(status);
		}
	});

	test("www redirects permanently to the apex host", () => {
		const response = visit("https://www.yen.chat/docs?ref=seo");
		expect(response.status).toBe(308);
		expect(response.headers.get("location")).toBe(
			"https://yen.chat/docs?ref=seo",
		);
	});
});
