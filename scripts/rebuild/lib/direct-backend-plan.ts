// The direct `libghostty-vt` backend in the plan (`_docs/todos.md` → POSSIBLE
// LATER). The pane ledger and the Phase 4 exit rule read their sentences from
// this entry, so a sentence that stands elsewhere in the plan does not count.

export const ENTRY_HEADING = "### Direct `libghostty-vt` backend";

/** The entry's text up to the next heading of its level or above; empty when the plan has no entry. */
export function directBackendEntry(plan: string): string {
	const lines = plan.split("\n");
	const start = lines.indexOf(ENTRY_HEADING);
	if (start < 0) return "";
	const rest = lines.slice(start + 1);
	const end = rest.findIndex((line) => /^#{1,3} /.test(line));
	return (end < 0 ? rest : rest.slice(0, end)).join("\n");
}
