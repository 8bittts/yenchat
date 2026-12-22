import type { Metadata } from "next";
import Link from "next/link";
import { PageShell } from "@/components/shared/page-shell";
import { NOINDEX_ROBOTS } from "@/lib/seo";

export const metadata: Metadata = {
	title: "404 - Page Not Found",
	description: "The requested YEN page does not exist.",
	robots: NOINDEX_ROBOTS,
};

export default function NotFound() {
	return (
		<PageShell mainClassName="ed-page">
			<section className="ph-wrap ed-story ed-story-head">
				<p className="ed-label">YEN / 404</p>
				<h1>Page not found.</h1>
				<div className="ph-actions">
					<Link href="/" className="ph-primary">
						Go home ↗
					</Link>
					<Link href="/#guide" className="ed-text-link">
						Open the field guide
					</Link>
				</div>
			</section>
		</PageShell>
	);
}
