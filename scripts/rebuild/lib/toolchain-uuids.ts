// The build-toolchain cause of the candidate audit's UUIDs (`_docs/16-rebuild.md`
// → Candidate root → Build toolchain): the release link map declares the UUID
// of each copied Mach-O file under `Contents/Resources/bin/`, and the
// thumbnail tools the host build compiles take a new UUID under another
// Xcode and SDK. One record names both toolchains and, per path, the
// release's UUIDs and the ones the candidate root and the tracked host build
// gave; the generator (`87-candidate-audit.ts --toolchain-uuids`) reads both
// builds and refuses when they differ, because then the change is not the
// toolchain's. The cause holds only for its toolchain pair; any other path
// whose UUID must match and does not stays a finding.

import type { AuditFinding, DeclaredMacho, MachoFacts } from "./build-audit";
import type { Toolchain } from "./toolchain-cause";

export const TOOLCHAIN_UUIDS = "rebuild/build/candidate/toolchain-uuids.json";

type Uuids = { arch: string; uuid: string }[];

export interface ToolchainUuids {
	cause: string;
	/** The toolchain of the release the link map was captured from (`rebuild/reference.json`). */
	reference: Toolchain;
	/** The candidate's toolchain (`CANDIDATE_TOOLCHAIN`). */
	host: Toolchain;
	paths: Record<
		string,
		{ reference: Uuids; candidate: Uuids; tracked_host: Uuids }
	>;
}

const CAUSE =
	"The linker derives a Mach-O file's UUID from its content, and the host build compiles the thumbnail tools with the candidate's Xcode and SDK, so their UUIDs differ from the release's. The candidate root and the tracked host build, made in different folders, give the same UUIDs, so the change follows the toolchain.";

const key = (u: Uuids) =>
	u
		.map((x) => `${x.arch} ${x.uuid}`)
		.sort()
		.join(",");

/** The record: each path whose UUID must match the release and does not, with the UUIDs of both builds. */
export function toolchainUuidRecord(input: {
	declared: DeclaredMacho[];
	candidate: MachoFacts[];
	trackedHost: MachoFacts[];
	reference: Toolchain;
	host: Toolchain;
}): ToolchainUuids {
	const candidate = new Map(input.candidate.map((m) => [m.path, m]));
	const host = new Map(input.trackedHost.map((m) => [m.path, m]));
	const paths: ToolchainUuids["paths"] = {};
	for (const d of [...input.declared].sort((a, b) =>
		a.path < b.path ? -1 : 1,
	)) {
		const c = candidate.get(d.path);
		if (!d.uuid_must_match || !c || key(c.uuids) === key(d.uuids)) continue;
		const h = host.get(d.path);
		if (!h || key(h.uuids) !== key(c.uuids))
			throw new Error(
				`${d.path}: the candidate root and the tracked host build give other UUIDs`,
			);
		paths[d.path] = {
			reference: d.uuids,
			candidate: c.uuids,
			tracked_host: h.uuids,
		};
	}
	return {
		cause: CAUSE,
		reference: input.reference,
		host: input.host,
		paths,
	};
}

const samePair = (a: Toolchain, b: Toolchain) =>
	a.xcode_build === b.xcode_build && a.sdk_build === b.sdk_build;

/** Why the cause does not hold for one declared path, or null when it holds. */
function notHolding(
	r: ToolchainUuids,
	d: DeclaredMacho | undefined,
	p: ToolchainUuids["paths"][string],
	toolchains: { reference: Toolchain; host: Toolchain },
): string | null {
	if (!samePair(r.reference, toolchains.reference))
		return `the recorded reference toolchain ${r.reference.xcode_build}/${r.reference.sdk_build} is not ${toolchains.reference.xcode_build}/${toolchains.reference.sdk_build}`;
	if (!samePair(r.host, toolchains.host))
		return `the recorded candidate toolchain ${r.host.xcode_build}/${r.host.sdk_build} is not the pinned ${toolchains.host.xcode_build}/${toolchains.host.sdk_build}`;
	if (!d?.uuid_must_match)
		return "the release link map does not require this path's UUID";
	if (key(d.uuids) !== key(p.reference))
		return "the release's UUIDs are not the recorded reference's";
	if (key(p.tracked_host) !== key(p.candidate))
		return "the candidate root and the tracked host build give other UUIDs";
	return null;
}

/**
 * The declared link map with the cause applied: each path the cause names
 * takes the recorded candidate UUIDs while the cause holds for it; otherwise
 * the path keeps the release's UUIDs and the cause is a finding.
 */
export function toolchainUuidMap(
	declared: DeclaredMacho[],
	record: ToolchainUuids | null,
	toolchains: { reference: Toolchain; host: Toolchain },
): { declared: DeclaredMacho[]; findings: AuditFinding[] } {
	const out = declared.map((d) => ({ ...d }));
	const findings: AuditFinding[] = [];
	for (const [path, p] of Object.entries(record?.paths ?? {})) {
		const entry = out.find((d) => d.path === path);
		const why = notHolding(record as ToolchainUuids, entry, p, toolchains);
		if (why)
			findings.push({
				reason: "link-map-uuid",
				where: path,
				detail: `the toolchain cause does not hold: ${why}`,
			});
		else if (entry) entry.uuids = p.candidate;
	}
	return { declared: out, findings };
}
