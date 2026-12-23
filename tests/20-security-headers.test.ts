import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildCSP } from "../lib/csp/policy";

const config = JSON.parse(
	readFileSync(join(import.meta.dir, "../vercel.json"), "utf8"),
) as {
	headers: { source: string; headers: { key: string; value: string }[] }[];
	redirects: { source: string; destination: string }[];
};

describe("security headers", () => {
	test("every response carries this header set and no other", () => {
		// The CSP comes from proxy.ts: a second one here would block the site.
		const global = config.headers.filter((rule) => rule.source === "/(.*)");
		expect(
			global.map((rule) =>
				Object.fromEntries(rule.headers.map(({ key, value }) => [key, value])),
			),
		).toEqual([
			{
				"Strict-Transport-Security":
					"max-age=31536000; includeSubDomains; preload",
				"X-Content-Type-Options": "nosniff",
				"X-Frame-Options": "DENY",
				"Referrer-Policy": "strict-origin-when-cross-origin",
				"Cross-Origin-Opener-Policy": "same-origin",
				"Cross-Origin-Resource-Policy": "same-origin",
				"Permissions-Policy":
					"camera=(), microphone=(), geolocation=(), browsing-topics=(), payment=(), usb=()",
			},
		]);
	});

	test("the page policy allows this site, Vercel's beacons and YouTube frames only", () => {
		expect(buildCSP("n").split("; ")).toEqual([
			"default-src 'self'",
			"script-src 'self' 'nonce-n'",
			"script-src-attr 'none'",
			"worker-src 'self' blob:",
			"style-src 'self' 'unsafe-inline'",
			"font-src 'self'",
			"img-src 'self' data:",
			"connect-src 'self' https://vitals.vercel-insights.com https://*.vercel-insights.com",
			"frame-src https://www.youtube-nocookie.com",
			"frame-ancestors 'none'",
			"object-src 'none'",
			"base-uri 'self'",
			"form-action 'self'",
			"upgrade-insecure-requests",
		]);
	});

	test("inline scripts need an exact hash or the nonce, and development alone allows eval", () => {
		const hash = "sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=";
		const scripts = (csp: string) => csp.split("; ")[1];
		expect(scripts(buildCSP(undefined, [hash]))).toBe(
			`script-src 'self' '${hash}'`,
		);
		expect(scripts(buildCSP("n", [hash]))).toBe(
			`script-src 'self' 'nonce-n' '${hash}'`,
		);
		expect(scripts(buildCSP("n", [], true))).toBe(
			"script-src 'self' 'nonce-n' 'unsafe-eval'",
		);
		expect(() => buildCSP(undefined, ["sha256-invalid"])).toThrow(
			"invalid CSP script hash",
		);
	});

	test("only content-hashed paths are cached as immutable", () => {
		const immutable = config.headers.filter((rule) =>
			rule.headers.some(({ value }) => value.includes("immutable")),
		);
		expect(immutable.map((rule) => rule.source)).toEqual([
			"/_next/static/(.*)",
		]);
	});

	test("short links lead only to this site or to an account YEN owns", () => {
		const owned = [
			/^\/#[a-z-]+$/,
			/^https:\/\/github\.com\/8bittts\/yenchat$/,
			/^https:\/\/twitter\.com\/yenFTW$/,
		];
		expect(config.redirects.length).toBeGreaterThan(0);
		expect(
			config.redirects.filter(
				({ destination }) =>
					!owned.some((pattern) => pattern.test(destination)),
			),
		).toEqual([]);
	});
});
