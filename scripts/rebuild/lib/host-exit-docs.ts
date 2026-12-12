// The docs half of the Phase 3 exit row `HEX-align-docs-gates`
// (`_docs/16-rebuild.md` → Phase 3 exit check): the architecture, build and
// quality docs cite the tracked host facts they rely on, every cited anchor
// of the owner doc exists and names one heading, every rebuild path they name exists, and none of
// them states that the tracked host ships. The public surfaces describe the
// app that ships, so before the release none of them names the rebuild. It
// reads text and tests paths only, so it runs offline.

export const ALIGN_DOCS = [
	"_docs/01-architecture.md",
	"_docs/05-infrastructure.md",
	"_docs/09-quality.md",
] as const;
/** What the public reads: the repository pages, the model index, the homepage, the manual, the docs page and the legal page. */
export const PUBLIC_SURFACES = [
	"README.md",
	"CONTRIBUTING.md",
	"public/llms.txt",
	"app/home-client.tsx",
	"components/home/operator-guide.tsx",
	"app/docs/docs-client.tsx",
	"app/terms/terms-client.tsx",
] as const;
export const OWNER_DOC = "_docs/16-rebuild.md";
const OWNER_LINK = "16-rebuild.md";

/** A citing sentence: one line of `doc` that holds `says` and links the owner doc's `anchor`. */
export interface Cite {
	doc: (typeof ALIGN_DOCS)[number];
	anchor: string;
	says: string;
	fact: string;
}

const [ARCH, INFRA, QUALITY] = ALIGN_DOCS;

export const CITES: Cite[] = [
	{
		doc: ARCH,
		anchor: "tracked-host",
		says: "ships nothing",
		fact: "what the tracked host is and that it ships nothing",
	},
	{
		doc: ARCH,
		anchor: "one-path-per-file",
		says: "without rebuilding it",
		fact: "the host compiles tracked sources with no overlay step and links the declared engine",
	},
	{
		doc: ARCH,
		anchor: "host-layout",
		says: "53-tracked-host.ts --write",
		fact: "53 writes yen-app/, so no file there is edited by hand",
	},
	{
		doc: INFRA,
		anchor: "two-pipelines",
		says: "builds rebuild candidates only",
		fact: "the reference pipeline produces every public release",
	},
	{
		doc: INFRA,
		anchor: "engine",
		says: "54-tracked-build.ts",
		fact: "54 builds from tracked sources and refuses another engine artifact",
	},
	{
		doc: INFRA,
		anchor: "two-pipelines",
		says: "48-two-pipelines.ts",
		fact: "one commit bumps both pipelines",
	},
	{
		doc: INFRA,
		anchor: "build-responsibilities",
		says: "46-build-duties.ts",
		fact: "which duties moved to the host and which stay release-only",
	},
	{
		doc: INFRA,
		anchor: "unplanned-files",
		says: "host-admission",
		fact: "a new overlay file needs an admission entry",
	},
	{
		doc: QUALITY,
		anchor: "native-test-record",
		says: "native lanes",
		fact: "the native lanes run the reference project",
	},
	{
		doc: QUALITY,
		anchor: "matrix-rows-and-the-vt-backend",
		says: "build-for-testing",
		fact: "what a native run of the host needs",
	},
];

export interface DocCheck {
	findings: string[];
	cites: number;
	links: number;
	paths: number;
	/** Public surfaces read. */
	surfaces: number;
}

/** How many headings give each GitHub slug: lowercase, punctuation dropped, spaces as hyphens; a heading in a code fence is none. */
export function headingCounts(markdown: string): Map<string, number> {
	const seen = new Map<string, number>();
	let fenced = false;
	for (const line of markdown.split("\n")) {
		if (line.startsWith("```")) fenced = !fenced;
		const h = fenced ? null : /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
		if (!h) continue;
		const base = (h[1] ?? "")
			.toLowerCase()
			.replace(/[^\p{L}\p{N} _-]/gu, "")
			.replace(/ /g, "-");
		seen.set(base, (seen.get(base) ?? 0) + 1);
	}
	return seen;
}

/** GitHub's heading anchors: the slug, and a repeat numbered from 1. */
export function headingAnchors(markdown: string): Set<string> {
	const out = new Set<string>();
	for (const [base, count] of headingCounts(markdown))
		for (let n = 0; n < count; n++) out.add(n === 0 ? base : `${base}-${n}`);
	return out;
}

/**
 * Whether an anchor names a heading whose text the document repeats: the bare
 * slug reaches only the first one, and a numbered slug moves when a heading
 * is added, so neither can be cited.
 */
export function ambiguousAnchor(
	counts: Map<string, number>,
	anchor: string,
): boolean {
	if ((counts.get(anchor) ?? 0) > 1) return true;
	const numbered = /^(.*)-(\d+)$/.exec(anchor);
	if (!numbered) return false;
	return Number(numbered[2]) < (counts.get(numbered[1] ?? "") ?? 0);
}

function citeFindings(texts: Record<string, string | undefined>): string[] {
	const out: string[] = [];
	for (const c of CITES) {
		const link = `(${OWNER_LINK}#${c.anchor})`;
		const lines = (texts[c.doc] ?? "").split("\n");
		if (!lines.some((l) => l.includes(c.says) && l.includes(link)))
			out.push(
				`${c.doc}: no sentence holds "${c.says}" and cites ${OWNER_LINK}#${c.anchor} (${c.fact})`,
			);
	}
	return out;
}

/** Every link into the owner doc that names an anchor. */
function ownerLinks(text: string): string[] {
	return [...text.matchAll(/\]\((?:\.\/)?16-rebuild\.md#([^)\s]+)\)/g)].map(
		(m) => m[1] ?? "",
	);
}

function anchorFindings(texts: Record<string, string | undefined>): {
	findings: string[];
	links: number;
} {
	const owner = texts[OWNER_DOC];
	if (owner === undefined)
		return { findings: [`${OWNER_DOC}: missing`], links: 0 };
	const anchors = headingAnchors(owner);
	const counts = headingCounts(owner);
	const findings: string[] = [];
	let links = 0;
	for (const doc of ALIGN_DOCS)
		for (const a of ownerLinks(texts[doc] ?? "")) {
			links += 1;
			if (!anchors.has(a))
				findings.push(
					`${doc}: cites ${OWNER_LINK}#${a}, a heading ${OWNER_DOC} lacks`,
				);
			else if (ambiguousAnchor(counts, a))
				findings.push(
					`${doc}: cites ${OWNER_LINK}#${a}, a heading ${OWNER_DOC} has more than once`,
				);
		}
	return { findings, links };
}

const REBUILD_PATH = /^(scripts\/rebuild\/|rebuild\/|yen-app\/|yen-vt\/)/;
const BARE_SCRIPT = /^\d{2,3}-[a-z0-9-]+\.ts$/;

/** The rebuild paths a doc names in code and the relative files it links, each as a repository path. */
export function namedPaths(doc: string, text: string): string[] {
	const out = new Set<string>();
	for (const m of text.matchAll(/`([^`\n]+)`/g)) {
		const word = (m[1] ?? "").trim().split(/\s+/)[0] ?? "";
		if (/[<>*$~{}]/.test(word)) continue;
		if (REBUILD_PATH.test(word) || BARE_SCRIPT.test(word)) out.add(word);
	}
	const dir = doc.slice(0, doc.lastIndexOf("/"));
	for (const m of text.matchAll(/\]\(([^)\s]+)\)/g)) {
		const target = (m[1] ?? "").split("#")[0] ?? "";
		if (target === "" || /^[a-z]+:/.test(target)) continue;
		out.add(resolve(dir, target));
	}
	return [...out].sort();
}

function resolve(dir: string, target: string): string {
	const parts = dir.split("/").filter(Boolean);
	for (const p of target.split("/")) {
		if (p === "..") parts.pop();
		else if (p !== "." && p !== "") parts.push(p);
	}
	return parts.join("/");
}

function pathExists(path: string, exists: (p: string) => boolean): boolean {
	if (!BARE_SCRIPT.test(path)) return exists(path);
	return exists(`scripts/rebuild/${path}`) || exists(`scripts/${path}`);
}

function pathFindings(
	texts: Record<string, string | undefined>,
	exists: (p: string) => boolean,
): { findings: string[]; paths: number } {
	const findings: string[] = [];
	let paths = 0;
	for (const doc of ALIGN_DOCS)
		for (const p of namedPaths(doc, texts[doc] ?? "")) {
			paths += 1;
			if (!pathExists(p, exists))
				findings.push(`${doc}: names ${p}, which is not in the tree`);
		}
	return { findings, paths };
}

const HOST = /tracked host|`yen-app\/`/i;
const SHIP_CLAIM =
	/\b(?:ships|shipped|ship)\b|\b(?:produces?|builds?|makes?) (?:every|each|the|all|a) (?:public )?releases?\b|\bis authoritative\b|\breleases? (?:are built|is built|come|comes) from\b|\bis the (?:release|shipping) (?:pipeline|line)\b|\breplaces? the release (?:scripts|pipeline)\b/gi;
const NEGATED_BEFORE = /\b(?:not|never|no longer|nothing)\s+(?:be\s+)?$/i;
const NEGATED_AFTER = /^\s+(?:nothing|no\b)/i;

/** The clauses of a line that state the tracked host ships, with link text and targets dropped. */
export function shipClaims(line: string): string[] {
	const plain = line.replace(/\[[^\]]*\]\([^)]*\)/g, "");
	return plain
		.split(/;|\.\s+(?=[A-Z`])|,\s+and\s+/)
		.filter((clause) => HOST.test(clause))
		.filter((clause) =>
			[...clause.matchAll(SHIP_CLAIM)].some((m) => {
				const at = m.index ?? 0;
				const before = clause.slice(Math.max(0, at - 24), at);
				const after = clause.slice(at + m[0].length);
				return !NEGATED_BEFORE.test(before) && !NEGATED_AFTER.test(after);
			}),
		)
		.map((c) => c.trim());
}

function shipFindings(texts: Record<string, string | undefined>): string[] {
	const out: string[] = [];
	for (const doc of ALIGN_DOCS)
		for (const line of (texts[doc] ?? "").split("\n"))
			for (const c of shipClaims(line))
				out.push(`${doc}: states that the tracked host ships: "${c}"`);
	return out;
}

const REBUILD_NAME =
	/\byen-(?:app|vt|direct)\b|\blibghostty-vt\b|\b(?:tracked|extracted) host\b|\bscripts\/rebuild\b/i;

function surfaceFindings(texts: Record<string, string | undefined>): string[] {
	return PUBLIC_SURFACES.flatMap((doc) =>
		(texts[doc] ?? "")
			.split("\n")
			.filter((l) => REBUILD_NAME.test(l))
			.map(
				(l) => `${doc}: names the rebuild before its release: "${l.trim()}"`,
			),
	);
}

export function docFindings(
	texts: Record<string, string | undefined>,
	exists: (path: string) => boolean,
): DocCheck {
	const missing = [...ALIGN_DOCS, ...PUBLIC_SURFACES]
		.filter((d) => texts[d] === undefined)
		.map((d) => `${d}: missing`);
	const anchors = anchorFindings(texts);
	const paths = pathFindings(texts, exists);
	const findings = [
		...missing,
		...citeFindings(texts),
		...anchors.findings,
		...paths.findings,
		...shipFindings(texts),
		...surfaceFindings(texts),
	];
	if (anchors.links === 0) findings.push("no link into the owner doc was read");
	if (paths.paths === 0) findings.push("no named path was read");
	return {
		findings,
		cites: CITES.length,
		links: anchors.links,
		paths: paths.paths,
		surfaces: PUBLIC_SURFACES.filter((d) => texts[d] !== undefined).length,
	};
}
