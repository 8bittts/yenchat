import type { MetadataRoute } from "next";

/**
 * `/api` holds nothing: without its rule Googlebot still crawled it and reported
 * a 404. `/stable` holds release files. No trailing slash, so each rule also
 * covers the bare path. `/download` and `/cookies` stay crawlable so a crawler
 * sees the noindex header and the redirect.
 *
 * One group serves every crawler, because a named crawler without a group of
 * its own follows `*`.
 */
export default function robots(): MetadataRoute.Robots {
	return {
		rules: { userAgent: "*", allow: "/", disallow: ["/api", "/stable"] },
		sitemap: "https://yen.chat/sitemap.xml",
	};
}
