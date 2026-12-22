import type { ReactNode } from "react";
import { Footer } from "@/components/shared/footer";
import { Header } from "@/components/shared/header";

interface PageShellProps {
	mainClassName?: string;
	siteOrigin?: string;
	children: ReactNode;
}

export function PageShell({
	mainClassName = "flex-1",
	siteOrigin = "",
	children,
}: PageShellProps) {
	return (
		<div className="ph-site min-h-dvh flex flex-col bg-background text-text-primary">
			<a href="#main-content" className="skip-link">
				Skip to main content
			</a>
			<Header siteOrigin={siteOrigin} />
			<main id="main-content" className={mainClassName}>
				{children}
			</main>
			<Footer siteOrigin={siteOrigin} />
		</div>
	);
}
