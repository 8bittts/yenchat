// Record the thread and ordering contract of the terminal adapter
// (`_docs/16-rebuild.md` → Terminal adapter and capability assignment) from
// the invariants in `lib/adapter-contract.ts` and the source lines
// `42-adapter-operations.ts` resolved into `rebuild/adapter/sources.json`.
// It reads committed files only, so tests/210 derives the same bytes.
//
// Usage: bun scripts/rebuild/45-adapter-contract.ts [--check]

import { canonicalJson, sha256 } from "../lib/rebuild-data";
import { INVARIANTS, type Invariant } from "./lib/adapter-contract";
import type { Sources } from "./lib/adapter-derive";
import { CONTRACT_FILE, readJsonAt, SOURCES_FILE } from "./lib/adapter-model";
import { writeOrCheck } from "./lib/exit-data";
import { REPO_ROOT } from "./lib/host";

function invariantFindings(inv: Invariant, sources: Sources): string[] {
	const problems: string[] = [];
	if (inv.cites.length + inv.guides.length === 0) {
		problems.push(`${inv.key}: no source line or guide section`);
	}
	for (const name of inv.cites) {
		if (!sources.cites[name])
			problems.push(`${inv.key}: cite ${name} unresolved`);
	}
	for (const ref of inv.guides) {
		const [page, heading] = ref.split("#");
		if (!sources.guides[page as string]?.headings.includes(heading as string)) {
			problems.push(`${inv.key}: guide section ${ref} not found`);
		}
	}
	if (inv.catch_test.trim().length === 0) problems.push(`${inv.key}: no test`);
	if (inv.evidence === "unverified" && !inv.settle_by) {
		problems.push(`${inv.key}: unverified without the run that settles it`);
	}
	return problems;
}

/** Problems that make the contract wrong; empty means it holds. */
export function contractFindings(
	invariants: Invariant[],
	sources: Sources,
): string[] {
	const problems = invariants.flatMap((inv) => invariantFindings(inv, sources));
	if (invariants.length === 0) problems.push("the contract has no invariant");
	return problems;
}

export function buildContract(
	root: string = REPO_ROOT,
	invariants: Invariant[] = INVARIANTS,
): { text: string; problems: string[] } {
	const sources = readJsonAt<Sources>(root, SOURCES_FILE);
	const problems = contractFindings(invariants, sources);
	const entries = invariants.map((inv) => ({
		applies_to: inv.applies_to,
		catch_test: inv.catch_test,
		evidence: inv.evidence,
		guides: inv.guides,
		invariant: inv.invariant,
		key: inv.key,
		settle_by: inv.settle_by ?? null,
		sources: inv.cites.flatMap((name) => {
			const c = sources.cites[name];
			return c ? [`${c.path}:${c.line}`] : [];
		}),
	}));
	const text = canonicalJson({
		evidence: "source-inspected",
		invariants: entries,
		sources_sha256: sha256(JSON.stringify(sources.cites)),
		unverified: entries
			.filter((e) => e.evidence === "unverified")
			.map((e) => e.key),
	});
	return { text, problems };
}

function main(): void {
	const check = process.argv.includes("--check");
	const { text, problems } = buildContract();
	if (problems.length > 0) {
		for (const p of problems) console.error(`FAIL ${p}`);
		process.exit(1);
	}
	const stale = writeOrCheck(REPO_ROOT, [[CONTRACT_FILE, text]], check);
	const n = (JSON.parse(text) as { invariants: unknown[] }).invariants.length;
	if (check && stale > 0) {
		console.error(`FAIL|adapter-contract|invariants=${n} stale=${stale}`);
		process.exit(1);
	}
	console.log(
		`RAN|adapter-contract|invariants=${n} ${check ? "stale=0" : `written=${stale}`}`,
	);
}

if (import.meta.main) main();
