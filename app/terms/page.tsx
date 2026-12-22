import { buildPublicPageMetadata, PUBLIC_PAGE_SEO } from "@/lib/seo";
import { TermsPageClient } from "./terms-client";

export const metadata = buildPublicPageMetadata(PUBLIC_PAGE_SEO.terms);

export default function TermsPage() {
	return <TermsPageClient />;
}
