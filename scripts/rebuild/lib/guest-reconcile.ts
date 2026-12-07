// Match every file, preference key and keychain item a guest run wrote to an
// `upgrade-state` row, a `guest-written-state` row or a recorded exemption
// (`_docs/16-rebuild.md` → Reference runs in the guest). The rules live in
// `guest-rules.ts`; this file holds only the matching, so a negative control
// can feed it an injected item.

export type ItemKind = "file" | "pref" | "keychain";

export interface WrittenItem {
	kind: ItemKind;
	/** file: placeholder path; pref: `<domain> <key>`; keychain: `<class>|<service>|<account>`. */
	key: string;
	change: string;
	runs: string[];
	/** True when the same item also changed in a run's control window, before the app started. */
	in_control: boolean;
}

export interface Rule {
	/** A `UPS-` or `RWS-` row ID, or `exempt.<name>`. */
	id: string;
	kind: ItemKind;
	pattern: RegExp;
}

export interface Match {
	item: WrittenItem;
	rule: string | null;
	candidates: string[];
}

export interface ReconcileResult {
	matches: Match[];
	findings: string[];
	/** Rule ID → the items it matched. */
	byRule: Map<string, WrittenItem[]>;
}

/**
 * Match each item to exactly one rule. An item no rule matches, an item two
 * rules match, and a `RWS-` or `exempt.` rule that matches no item each fail;
 * a `UPS-` rule may match nothing, because a run need not write every location.
 */
export function reconcile(
	items: WrittenItem[],
	rules: Rule[],
): ReconcileResult {
	const findings: string[] = [];
	const byRule = new Map<string, WrittenItem[]>();
	const ids = new Set<string>();
	for (const rule of rules) {
		if (ids.has(`${rule.kind}:${rule.id}:${rule.pattern.source}`))
			findings.push(`duplicate rule ${rule.id}`);
		ids.add(`${rule.kind}:${rule.id}:${rule.pattern.source}`);
	}
	const matches = items.map((item) => {
		const candidates = [
			...new Set(
				rules
					.filter((r) => r.kind === item.kind && r.pattern.test(item.key))
					.map((r) => r.id),
			),
		];
		if (candidates.length === 0)
			findings.push(`unmatched ${item.kind} ${item.key}`);
		if (candidates.length > 1)
			findings.push(
				`ambiguous ${item.kind} ${item.key}: ${candidates.join(", ")}`,
			);
		const rule = candidates.length === 1 ? (candidates[0] as string) : null;
		if (rule) byRule.set(rule, [...(byRule.get(rule) ?? []), item]);
		return { item, rule, candidates };
	});
	for (const rule of rules) {
		if (rule.id.startsWith("UPS-")) continue;
		if (!byRule.has(rule.id))
			findings.push(`rule ${rule.id} matches no written item`);
	}
	return { matches, findings, byRule };
}

/** One item per distinct kind and key across runs, with the runs that wrote it. */
export function mergeItems(
	perRun: { run: string; items: Omit<WrittenItem, "runs">[] }[],
): WrittenItem[] {
	const out = new Map<string, WrittenItem>();
	for (const { run, items } of perRun) {
		for (const item of items) {
			const key = `${item.kind}\u0000${item.key}`;
			const seen = out.get(key);
			if (seen) {
				if (!seen.runs.includes(run)) seen.runs.push(run);
				seen.in_control ||= item.in_control;
				if (!seen.change.split(",").includes(item.change))
					seen.change = [...seen.change.split(","), item.change]
						.sort()
						.join(",");
			} else out.set(key, { ...item, runs: [run] });
		}
	}
	return [...out.values()].sort((a, b) =>
		`${a.kind} ${a.key}` < `${b.kind} ${b.key}` ? -1 : 1,
	);
}
