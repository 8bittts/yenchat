// Pure row builders for the source inventory (`_docs/16-rebuild.md` ->
// Source inventory). 05-source-inventory.ts gathers the facts; these
// functions turn them into rows, so the attribution rules live in one place.

import type { Row } from "../../lib/rebuild-data";
import type { FileHistory, Trace, TraceStep } from "./overlay-trace";
import { extensionKind, rowId } from "./tree";

export const OWNER = "_docs/16-rebuild.md";
export const NEUTRALIZE_SOURCE =
	"scripts/10-update-ghostty.sh#neutralize_vendored_agent_files";
export const VERSION_SYNC_SOURCE = "scripts/02-sync-versions.sh";
const PATCH_CALL = /^apply_overlay_patch ([a-z0-9-]+)$/;
const OVERLAY_COPY = /^cp -Rp overlays\/\* ghostty\/$/;

/** The change input a traced step stands for, for one file it changed. */
export function mechanismFor(step: TraceStep, path: string): string {
	if (step.source === NEUTRALIZE_SOURCE) return "vendor:neutralize-agent-files";
	if (step.source === VERSION_SYNC_SOURCE) return "vendor:version-sync";
	const patch = PATCH_CALL.exec(step.command.trim());
	if (patch) return `patch:${patch[1]}`;
	if (OVERLAY_COPY.test(step.command.trim())) return `overlay:${path}`;
	return `step:${step.source}:${step.line}`;
}

export function isPatchCall(step: TraceStep): string | null {
	return PATCH_CALL.exec(step.command.trim())?.[1] ?? null;
}

export function isOverlayCopy(step: TraceStep): boolean {
	return OVERLAY_COPY.test(step.command.trim());
}

export interface Origin {
	origin: "yen-owned" | "patched" | "inherited" | "removed";
	upstream_path: string | null;
	upstream_sha256: string | null;
}

export function originOf(
	finalSha: string | undefined,
	history: FileHistory | undefined,
	pristine: Map<string, string>,
): Origin {
	if (!history || history.upstream === null) {
		return { origin: "yen-owned", upstream_path: null, upstream_sha256: null };
	}
	const upstreamSha = pristine.get(history.upstream) ?? null;
	if (finalSha === undefined) {
		return {
			origin: "removed",
			upstream_path: history.upstream,
			upstream_sha256: upstreamSha,
		};
	}
	return {
		origin: finalSha === upstreamSha ? "inherited" : "patched",
		upstream_path: history.upstream,
		upstream_sha256: upstreamSha,
	};
}

export function mechanismsOf(
	trace: Trace,
	history: FileHistory | undefined,
	path: string,
): string[] {
	const out = new Set<string>();
	for (const n of history?.steps ?? []) {
		const step = trace.steps.get(n);
		if (step) out.add(mechanismFor(step, path));
	}
	return [...out].sort();
}

export interface SourceFacts {
	path: string;
	units: string[];
	evidence: "executed" | "source-inspected";
	sha256: string | null;
	origin: Origin;
	mechanisms: string[];
}

export function sourceRow(root: string, facts: SourceFacts): Row {
	return {
		id: rowId("SRC", `${root}:${facts.path}`),
		owner: OWNER,
		evidence: facts.evidence,
		root,
		path: facts.path,
		kind: extensionKind(facts.path),
		units: facts.units,
		sha256: facts.sha256,
		...facts.origin,
		mechanisms: facts.mechanisms,
	};
}

export function changeRow(
	kind: string,
	key: string,
	fields: Record<string, unknown>,
): Row {
	return {
		id: rowId("CHG", key),
		owner: OWNER,
		evidence: "executed",
		kind,
		key,
		...fields,
	};
}

/** Every mechanism a source row names must be a change-input key. */
export function unknownMechanisms(sources: Row[], changes: Row[]): string[] {
	const keys = new Set(changes.map((row) => String(row.key)));
	const missing = new Set<string>();
	for (const row of sources) {
		for (const m of (row.mechanisms as string[]) ?? []) {
			if (!keys.has(m)) missing.add(m);
		}
	}
	return [...missing].sort();
}
