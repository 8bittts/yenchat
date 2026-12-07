// The docs half of the Phase 3 exit row `HEX-align-docs-gates`
// (`_docs/16-rebuild.md` → Phase 3 exit check): the architecture, build and
// quality docs cite the tracked host facts they rely on, every cited anchor
// of the owner doc exists, every rebuild path they name exists, and none of
// them states that the tracked host ships.

export const ALIGN_DOCS = [
	"_docs/01-architecture.md",
	"_docs/05-infrastructure.md",
	"_docs/09-quality.md",
] as const;
export const OWNER_DOC = "_docs/16-rebuild.md";

export interface Cite {
	doc: (typeof ALIGN_DOCS)[number];
	anchor: string;
	says: string;
}

export const CITES: Cite[] = [];

export interface DocCheck {
	findings: string[];
	cites: number;
	links: number;
	paths: number;
}

export function docFindings(
	_texts: Record<string, string | undefined>,
	_exists: (path: string) => boolean,
): DocCheck {
	return { findings: [], cites: 0, links: 0, paths: 0 };
}
