// The inherited-file bump check (`_docs/16-rebuild.md` → Upstream tracking
// for the tracked host): between the manifest's revision and a new upstream
// revision, every inherited file whose blob changed, that was renamed or
// removed, and every new file under the host scope needs a recorded
// disposition keyed by path and new blob, so a later upstream change to the
// same file needs a new decision.

import { type RenamePair, type TreeEntry, underPrefix } from "./host-git";
import type { ManifestEntry } from "./host-inherited";

export const DISPOSITIONS_TSV = "rebuild/host/inherited-dispositions.tsv";
export const CHANGE_KINDS = ["changed", "renamed", "removed", "added"] as const;
export type ChangeKind = (typeof CHANGE_KINDS)[number];
export const FILE_DISPOSITIONS = ["take", "adapt", "skip"] as const;
/** `maintainer` reads the upstream diff; `operator` owns product decisions, so a skip is theirs. */
export const REVIEWER_ROLES = ["maintainer", "operator"] as const;
export const REMOVED_BLOB = "-";

export interface Change {
	kind: ChangeKind;
	/** The path at the new revision, or the old path for a removal. */
	path: string;
	/** The old path of a renamed file. */
	from_path: string | null;
	/** The blob at the new revision, or `-` for a removal. */
	blob: string;
}

export interface Disposition {
	kind: string;
	path: string;
	blob: string;
	disposition: string;
	reviewer: string;
	reason: string;
	line: number;
}

export interface BumpInput {
	entries: ManifestEntry[];
	/** The path prefixes the host inherits; a new file under one needs a disposition. */
	scope: string[];
	/** Whole trees at both revisions, so a rename out of the scope is still seen. */
	fromTree: Map<string, TreeEntry>;
	toTree: Map<string, TreeEntry>;
	renames: RenamePair[];
}

export interface BumpResult {
	changes: Change[];
	retired: number;
	findings: string[];
}

function entryChange(
	entry: ManifestEntry,
	input: BumpInput,
	renames: Map<string, string>,
): Change | null {
	const now = input.toTree.get(entry.path);
	if (now) {
		return now.blob === entry.blob
			? null
			: { kind: "changed", path: entry.path, from_path: null, blob: now.blob };
	}
	const target = renames.get(entry.path);
	const moved = target ? input.toTree.get(target) : undefined;
	if (target && moved) {
		return {
			kind: "renamed",
			path: target,
			from_path: entry.path,
			blob: moved.blob,
		};
	}
	return {
		kind: "removed",
		path: entry.path,
		from_path: null,
		blob: REMOVED_BLOB,
	};
}

/** Every change an inherited file or the host scope saw between two revisions. */
export function bumpChanges(input: BumpInput): BumpResult {
	const findings: string[] = [];
	const renames = new Map(input.renames.map((r) => [r.from, r.to]));
	const changes: Change[] = [];
	let retired = 0;
	for (const entry of input.entries) {
		const before = input.fromTree.get(entry.path);
		if (!before || before.blob !== entry.blob) {
			findings.push(
				`${entry.path}: the manifest pins blob ${entry.blob} but the from revision has ${before?.blob ?? "no such file"}`,
			);
			continue;
		}
		if (entry.label === "retire") {
			retired++;
			continue;
		}
		const change = entryChange(entry, input, renames);
		if (change) changes.push(change);
	}
	const renameTargets = new Set(renames.values());
	for (const [path, entry] of input.toTree) {
		if (!input.scope.some((prefix) => underPrefix(path, prefix))) continue;
		if (input.fromTree.has(path) || renameTargets.has(path)) continue;
		changes.push({ kind: "added", path, from_path: null, blob: entry.blob });
	}
	changes.sort((a, b) =>
		`${a.path}\t${a.kind}`.localeCompare(`${b.path}\t${b.kind}`),
	);
	return { changes, retired, findings };
}

export function parseDispositions(text: string): Disposition[] {
	const out: Disposition[] = [];
	text.split("\n").forEach((line, index) => {
		if (!line.trim() || line.startsWith("#")) return;
		const [kind, path, blob, disposition, reviewer, reason, extra] =
			line.split("\t");
		if (
			!kind ||
			!path ||
			!blob ||
			!disposition ||
			!reviewer ||
			extra !== undefined
		) {
			throw new Error(
				`dispositions line ${index + 1}: want kind, path, blob, disposition, reviewer and reason`,
			);
		}
		out.push({
			kind,
			path,
			blob,
			disposition,
			reviewer,
			reason: reason ?? "",
			line: index + 1,
		});
	});
	return out;
}

function dispositionProblems(d: Disposition): string[] {
	const problems: string[] = [];
	if (!(CHANGE_KINDS as readonly string[]).includes(d.kind))
		problems.push(`unknown kind ${d.kind}`);
	if (!(FILE_DISPOSITIONS as readonly string[]).includes(d.disposition)) {
		problems.push(
			`disposition ${d.disposition} is not one of ${FILE_DISPOSITIONS.join(", ")}`,
		);
	}
	if (!(REVIEWER_ROLES as readonly string[]).includes(d.reviewer)) {
		problems.push(
			`reviewer ${d.reviewer} is not one of ${REVIEWER_ROLES.join(", ")}`,
		);
	}
	if (d.disposition === "skip" && d.reason.trim().length < 8)
		problems.push("a skip needs a reason");
	if (d.disposition === "skip" && d.reviewer !== "operator")
		problems.push("a skip is the operator's decision");
	return problems.map((p) => `dispositions line ${d.line} (${d.path}): ${p}`);
}

export function changeKey(c: {
	kind: string;
	path: string;
	blob: string;
}): string {
	return `${c.kind}\t${c.path}\t${c.blob}`;
}

/** Findings for every change with no valid disposition, naming a stale one when it exists. */
export function dispositionFindings(
	changes: Change[],
	dispositions: Disposition[],
): string[] {
	const findings = dispositions.flatMap(dispositionProblems);
	const byKey = new Map(dispositions.map((d) => [changeKey(d), d]));
	for (const change of changes) {
		if (byKey.has(changeKey(change))) continue;
		const stale = dispositions.find(
			(d) => d.path === change.path && d.kind === change.kind,
		);
		const hint = stale
			? `; a disposition exists for blob ${stale.blob}, which is stale`
			: "";
		const from = change.from_path ? ` (from ${change.from_path})` : "";
		findings.push(
			`${change.kind} ${change.path}${from} blob ${change.blob}: no disposition${hint}`,
		);
	}
	return findings;
}

/** Disposition lines for the changes that have none, for the reviewer to complete. */
export function templateLines(
	changes: Change[],
	dispositions: Disposition[],
): string[] {
	const have = new Set(dispositions.map(changeKey));
	return changes
		.filter((c) => !have.has(changeKey(c)))
		.map(
			(c) =>
				`${c.kind}\t${c.path}\t${c.blob}\t<take|adapt|skip>\t<maintainer|operator>\t<reason>`,
		);
}

export function countKinds(changes: Change[]): Record<ChangeKind, number> {
	const counts = { changed: 0, renamed: 0, removed: 0, added: 0 };
	for (const c of changes) counts[c.kind]++;
	return counts;
}
