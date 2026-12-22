import {
	judge,
	type SessionCaseRecord,
} from "../../scripts/rebuild/lib/guest-sessions-judge";
import {
	SESSION_RUNS,
	type SessionPlan,
} from "../../scripts/rebuild/lib/guest-sessions-plan";

export type Change = (r: SessionCaseRecord) => void;
/**
 * One change: a path the record holds and its new value, or a name and what
 * changes the record. A path is split at each "/", or at each "." when it has
 * none, because some keys of a record hold a dot.
 */
export type Edit = [string, unknown];

export const planOf = (run: string) => SESSION_RUNS[run] as SessionPlan;

export const must = <T>(value: T | null | undefined): T => {
	if (value === null || value === undefined) throw new Error("no value");
	return value;
};

export function edit(r: SessionCaseRecord, [path, value]: Edit): void {
	if (typeof value === "function") return void value(r);
	const keys = path.split(path.includes("/") ? "/" : ".");
	const last = must(keys.pop());
	let at = r as unknown as Record<string, unknown>;
	for (const key of keys) at = must(at[key]) as Record<string, unknown>;
	if (!(last in at)) throw new Error(`the record holds no ${path}`);
	at[last] = value;
}

/** The edits that do not turn their fact, named `<session>.<stage>.<fact>`, from holding to failing. */
export function missedEdits(
	run: string,
	good: () => SessionCaseRecord,
	facts: Record<string, Edit[]>,
): string[] {
	const missed: string[] = [];
	for (const [fact, edits] of Object.entries(facts))
		for (const change of edits) {
			const r = good();
			const holds = () =>
				judge(r, planOf(run)).find(
					(f) => `${f.session}.${f.stage}.${f.fact}` === fact,
				)?.holds;
			const before = holds();
			edit(r, change);
			if (before !== true || holds() !== false)
				missed.push(`${fact}: ${change[0]}`);
		}
	return missed;
}
