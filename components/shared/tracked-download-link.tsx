"use client";

import { DOWNLOAD_HREF } from "@/lib/analytics/download-cta";
import { trackProductEvent } from "@/lib/analytics/product-analytics";

interface TrackedDownloadLinkProps {
	/** Funnel label passed straight through to the `download_click` event. */
	location: string;
	className: string;
	children: React.ReactNode;
	/** Origin for the link on another host (blog.yen.chat passes yen.chat). */
	siteOrigin?: string;
}

/**
 * Client island for a `/download` CTA that fires a Vercel Analytics event, so
 * the page around it can stay a Server Component. Keep `track` out of the pages:
 * it would turn a page's whole tree into client code.
 *
 * A plain anchor, not next/link: `/download` redirects to GitHub, and the CSP
 * blocks the fetch the router would make first.
 */
export function TrackedDownloadLink({
	location,
	className,
	children,
	siteOrigin = "",
}: TrackedDownloadLinkProps) {
	return (
		<a
			href={`${siteOrigin}${DOWNLOAD_HREF}`}
			className={className}
			onClick={() => trackProductEvent("download_click", { location })}
		>
			{children}
		</a>
	);
}
