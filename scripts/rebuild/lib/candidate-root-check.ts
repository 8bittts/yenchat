// The candidate root's maps and the judge of its committed records
// (`88-candidate-maps.ts`): the dependency and link map rows of the candidate,
// each compared with the reference root's `DLM` row of the same subject, the
// authored cause of every difference, and the rules a committed receipt,
// audit and control record must meet before they count as evidence for the
// tree that holds them.

import { type Row, sha256 } from "../../lib/rebuild-data";
import { type DeclaredMacho, installName } from "./build-audit";
import { prebuiltPath } from "./build-maps";
import { ENGINE_LIBRARY } from "./candidate-root";
import type { CodeDifference } from "./engine-code";
import type { HostInputs } from "./host-inputs";
import type { Toolchain } from "./toolchain-cause";
import { type ToolchainUuids, toolchainUuidMap } from "./toolchain-uuids";
import type { EngineDecl } from "./tracked-host";

export const CLM_ROWS = "rebuild/rows/candidate-link-map.jsonl";
const OWNER = "_docs/16-rebuild.md";

/** The fields each kind of map row is compared by. */
const COMPARED: Record<string, string[]> = {
	engine: ["sha256", "subject", "archive"],
	macho: ["archs", "linked", "rpaths", "uuids"],
	"swift-package": ["revision", "version"],
	vendored: ["sha256"],
	"zig-package": [],
};

/** A map entry's group: its kind, with the two Zig package families apart. */
export function groupOf(row: Row): string {
	const id = String(row.id);
	if (row.kind === "zig-package")
		return /^[A-Z]+-zig\.zmx\./.test(id) ? "zig.zmx" : "zig.engine";
	return String(row.kind);
}

function keyOf(row: Row): string {
	return `${groupOf(row)}|${row.subject}`;
}

/** One difference between the candidate map and the reference map. */
export interface MapDifference {
	group: string;
	subject: string;
	/** A compared field, or `only-candidate` or `only-reference`. */
	field: string;
}

/** The authored cause of one or more differences. */
export interface MapCause {
	group: string;
	/** An exact subject; absent for every subject of the group. */
	subject?: string;
	field: string;
	cause: string;
}

const same = (a: unknown, b: unknown) =>
	JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * How the maps are compared. Across two toolchains (`versionFree`) a linked
 * library counts by its install name and weak flag, as the 87 audit compares
 * it (`installName`), because each SDK stamps its own current versions; on
 * one toolchain pair the versions must match too.
 */
export interface MapCompare {
	versionFree: boolean;
}

const linkedNames = (v: unknown) =>
	[...new Set(((v as string[] | undefined) ?? []).map(installName))].sort();

function sameField(
	field: string,
	a: unknown,
	b: unknown,
	how: MapCompare,
): boolean {
	if (field === "linked" && how.versionFree)
		return same(linkedNames(a), linkedNames(b));
	return same(a, b);
}

/** Each library present in both entries whose current version moved, by install name. */
export function movedVersions(
	candidate: unknown,
	reference: unknown,
): { library: string; candidate: string; reference: string }[] {
	const version = (e: string) =>
		/ (\d+(?:\.\d+)*)(?:, weak)?$/.exec(e)?.[1] ?? "";
	const byName = (v: unknown) =>
		new Map(
			((v as string[] | undefined) ?? []).map((e) => [
				installName(e),
				version(e),
			]),
		);
	const c = byName(candidate);
	const r = byName(reference);
	return [...c]
		.filter(([name, v]) => r.has(name) && r.get(name) !== v)
		.map(([library, v]) => ({
			library,
			candidate: v,
			reference: r.get(library) as string,
		}))
		.sort((a, b) => a.library.localeCompare(b.library));
}

/** The differences between two maps, entry by entry. */
export function mapDifferences(
	candidate: Row[],
	reference: Row[],
	how: MapCompare = { versionFree: false },
): MapDifference[] {
	const ref = new Map(reference.map((r) => [keyOf(r), r]));
	const cand = new Map(candidate.map((r) => [keyOf(r), r]));
	const out: MapDifference[] = [];
	for (const [key, row] of cand) {
		const other = ref.get(key);
		const base = { group: groupOf(row), subject: String(row.subject) };
		if (!other) {
			out.push({ ...base, field: "only-candidate" });
			continue;
		}
		for (const field of COMPARED[String(row.kind)] ?? [])
			if (!sameField(field, row[field], other[field], how))
				out.push({ ...base, field });
	}
	for (const [key, row] of ref)
		if (!cand.has(key))
			out.push({
				group: groupOf(row),
				subject: String(row.subject),
				field: "only-reference",
			});
	return out.sort((a, b) =>
		`${a.group}|${a.subject}|${a.field}`.localeCompare(
			`${b.group}|${b.subject}|${b.field}`,
		),
	);
}

/** A pinned vendored binary's copy in the root, as the audit records it. */
export interface PinnedCopy {
	/** The bundle path the copy ships at. */
	path: string;
	sha256: string;
	uuids: unknown;
}

/**
 * The reference map as a candidate is judged by: the value of each vendored
 * path follows the pins of the commit the candidate built (`pins`, from
 * `pinnedVendorDigests`) instead of the reference release's. The vendored row
 * takes the pin as its digest; the bundle's Mach-O row takes the UUIDs of the
 * pinned copy the audit recorded, only when that copy's digest is the pin. A
 * row or copy that is missing, or a copy with another digest, is a finding
 * and leaves the reference value. Every other row is unchanged.
 */
export function pinnedReferenceMap(
	reference: Row[],
	pins: [string, string][],
	copies: PinnedCopy[],
): { rows: Row[]; findings: string[] } {
	const rows = reference.map((r) => ({ ...r }));
	const findings: string[] = [];
	const row = (kind: string, subject: string) =>
		rows.find((r) => r.kind === kind && r.subject === subject);
	for (const [path, pin] of pins) {
		const file = row("vendored", `vendor/${path}`);
		if (file) file.sha256 = pin;
		else findings.push(`the reference map has no vendor/${path}`);
		const bundlePath = `Contents/Resources/bin/${path.split("/").pop()}`;
		const binary = row("macho", bundlePath);
		const copy = copies.find((c) => c.path === bundlePath);
		if (!binary)
			findings.push(`the reference map has no Mach-O row for ${bundlePath}`);
		else if (!copy)
			findings.push(`the audit records no pinned copy of ${bundlePath}`);
		else if (copy.sha256 !== pin)
			findings.push(
				`the recorded copy of ${bundlePath} has digest ${copy.sha256}; the commit pins ${pin}`,
			);
		else binary.uuids = copy.uuids;
	}
	return { rows, findings };
}

function matches(c: MapCause, d: MapDifference): boolean {
	return (
		c.group === d.group &&
		c.field === d.field &&
		(c.subject === undefined || c.subject === d.subject)
	);
}

/**
 * The reference map with the 87 toolchain cause of the thumbnail tools'
 * UUIDs applied (`lib/toolchain-uuids.ts`): each path the cause names takes
 * the recorded candidate UUIDs while the cause holds for it; otherwise it
 * keeps its UUIDs and the cause is a finding. No second list is kept here.
 */
export function toolchainUuidRows(
	reference: Row[],
	record: ToolchainUuids | null,
	toolchains: { reference: Toolchain; host: Toolchain },
): { rows: Row[]; findings: string[] } {
	const rows = reference.map((r) => ({ ...r }));
	const declared: DeclaredMacho[] = rows
		.filter((r) => r.kind === "macho")
		.map((r) => ({
			path: String(r.subject),
			linked: (r.linked as string[]) ?? [],
			uuids: (r.uuids as DeclaredMacho["uuids"]) ?? [],
			uuid_must_match: prebuiltPath(String(r.subject)),
		}));
	const map = toolchainUuidMap(declared, record, toolchains);
	for (const d of map.declared) {
		const row = rows.find((r) => r.kind === "macho" && r.subject === d.path);
		if (row) row.uuids = d.uuids;
	}
	return {
		rows,
		findings: map.findings.map((f) => `${f.where}: ${f.detail}`),
	};
}

/** A difference with no cause, a cause with no text, and a cause that matches nothing each fail. */
export function causeFindings(
	differences: MapDifference[],
	causes: MapCause[],
): string[] {
	const out: string[] = [];
	for (const c of causes) {
		if (c.cause.trim() === "")
			out.push(`cause ${c.group}/${c.field}: empty cause`);
		if (!differences.some((d) => matches(c, d)))
			out.push(
				`cause ${c.group}/${c.subject ?? "*"}/${c.field} matches no difference`,
			);
	}
	for (const d of differences)
		if (!causes.some((c) => matches(c, d)))
			out.push(`difference ${d.group}/${d.subject}/${d.field} has no cause`);
	return out;
}

/** The candidate's map rows, each compared with the reference row of its subject. */
export function clmRows(
	candidate: Row[],
	reference: Row[],
	causes: MapCause[],
	how: MapCompare = { versionFree: false },
): Row[] {
	const diffs = mapDifferences(candidate, reference, how);
	const ref = new Map(reference.map((r) => [keyOf(r), r]));
	const causeOf = (group: string, subject: string) =>
		causes
			.filter((c) =>
				diffs.some(
					(d) => d.group === group && d.subject === subject && matches(c, d),
				),
			)
			.map((c) => c.cause);
	const row = (r: Row, side: string, refId: unknown): Row => {
		const group = groupOf(r);
		const subject = String(r.subject);
		const differs = diffs
			.filter((d) => d.group === group && d.subject === subject)
			.map((d) => d.field);
		const { id: _id, owner: _owner, evidence: _evidence, ...rest } = r;
		const other = side === "candidate" ? ref.get(keyOf(r)) : undefined;
		const moved =
			how.versionFree && r.kind === "macho" && other
				? movedVersions(r.linked, other.linked)
				: [];
		return {
			...rest,
			...(moved.length > 0 && { linked_versions_moved: moved }),
			causes: causeOf(group, subject),
			differs,
			evidence: "executed",
			id: `CLM-${side}.${group}.${sha256(`${group}|${subject}`).slice(0, 12)}`,
			owner: OWNER,
			reference: refId ?? null,
			side,
		};
	};
	const rows = candidate.map((r) => row(r, "candidate", ref.get(keyOf(r))?.id));
	const cand = new Set(candidate.map(keyOf));
	for (const r of reference)
		if (!cand.has(keyOf(r))) rows.push(row(r, "reference", r.id));
	return rows.sort((a, b) => String(a.id).localeCompare(String(b.id)));
}

// ---------------------------------------------------------------- record judge

/** What the committed receipt holds that the judge reads. */
export interface CandidateRecord {
	commit: string;
	host_inputs: HostInputs;
	/** `vendoredPinsSha256` of the pins the vendored folder was checked against: the commit's baseline files. */
	vendored_pins_sha256?: string;
	steps: { step: string; marker: string }[];
	bundle: { files: number; manifest_sha256: string; yen_commit: string };
	engine: {
		admission: { library: string; findings: string[] };
		files: { path: string; size: number; sha256: string }[];
		/** How a rebuilt library differs from the declared one (`86`): section sizes per member. */
		library_difference?: unknown;
	};
	unregistered: string;
	isolation_failures: string[];
	/** The toolchain the root built with (`toolchainFacts`). */
	toolchain?: Toolchain;
}

export interface CandidateControls {
	baseline_reasons: string[];
	after_reasons: string[];
	controls: { name: string; expected: string; reasons: string[] }[];
}

/**
 * The controls the candidate root must run, by name and the reasons, sorted
 * and joined by commas, each must fail for. The build setting reaches both
 * Xcode's build description and build.db and the tasks' search paths.
 */
export const REQUIRED_CONTROLS: Record<string, string> = {
	"header-from-other-build": "foreign-header",
	"undeclared-resource": "undeclared-resource",
	"symlink-into-checkout": "symlink-leaves-root",
	"build-setting-names-other-root": "absolute-path,search-path",
};

function commitFindings(r: CandidateRecord): string[] {
	const out: string[] = [];
	if (!/^[0-9a-f]{40}$/.test(r.commit))
		out.push("the record names no full commit");
	const source = r.steps.find((s) => s.step === "source")?.marker;
	if (source !== `HEAD=${r.commit}`)
		out.push("the root's source step checked out another commit");
	if (
		r.bundle.yen_commit.length < 7 ||
		!r.commit.startsWith(r.bundle.yen_commit)
	)
		out.push("the bundle was stamped with another commit");
	return out;
}

/**
 * A library admitted by structure has other bytes than the declared one. The
 * receipt must hold the section sizes of both, member by member, and they
 * may differ in the debug sections only: a rebuild in another folder changes
 * the path strings there, and a size change anywhere else is other code or
 * data. Equal sizes do not prove equal bytes: a receipt that also holds the
 * byte comparison (`code`) is judged by it, and one without it says nothing
 * about the code bytes.
 */
export function codeFindings(
	code: CodeDifference,
	covered: Covered = null,
): string[] {
	if (!(code.bytes > 0 && code.members > 0))
		return ["the receipt compared no code of the rebuilt engine library"];
	return [
		...(code.members_only_one_side === 0
			? []
			: [
					"the code comparison found libraries that do not hold the same members",
				]),
		...Object.entries(code.differing)
			.filter(
				([section, members]) =>
					!(
						covered &&
						section === covered.section &&
						members.length === 1 &&
						members[0] === covered.member
					),
			)
			.map(
				([section, members]) =>
					`the rebuilt engine library holds other bytes in ${section}: ${members.join(", ")}`,
			),
	];
}

/** The one member and section a holding engine shader cause covers (`lib/engine-shader-cause.ts`), or none. */
export type Covered = { section: string; member: string } | null;

function differenceFindings(difference: unknown, covered: Covered): string[] {
	const s = (
		difference as {
			sections?: {
				members?: unknown;
				members_only_one_side?: unknown;
				sections?: unknown;
			};
		} | null
	)?.sections;
	if (
		typeof difference !== "object" ||
		!s ||
		typeof s.sections !== "object" ||
		s.sections === null
	)
		return [
			"the receipt does not compare the rebuilt engine library's sections with the declared one's",
		];
	const out: string[] = [];
	if (!(typeof s.members === "number" && s.members > 0))
		out.push("the receipt compared no member of the rebuilt engine library");
	if (s.members_only_one_side !== 0)
		out.push(
			"the rebuilt engine library and the declared one do not hold the same members",
		);
	const outside = Object.keys(s.sections)
		.filter((name) => !name.startsWith("__DWARF,"))
		.sort();
	if (outside.length > 0)
		out.push(
			`the rebuilt engine library differs in size outside its debug sections: ${outside.join(", ")}`,
		);
	const code = (difference as { code?: CodeDifference }).code;
	if (code) out.push(...codeFindings(code, covered));
	return out;
}

function engineRecordFindings(
	r: CandidateRecord,
	decl: EngineDecl,
	covered: Covered,
): string[] {
	const out: string[] = [];
	const { library, findings } = r.engine.admission;
	if (!["equal", "structure"].includes(library) || findings.length > 0)
		out.push(`the engine was not admitted (${library})`);
	if (library === "structure")
		out.push(...differenceFindings(r.engine.library_difference, covered));
	const recorded = new Map(r.engine.files.map((x) => [x.path, x]));
	for (const f of decl.files) {
		const built = recorded.get(f.path);
		// A library admitted by structure differs by definition; the admission covers it.
		const compared = f.path !== ENGINE_LIBRARY || library === "equal";
		if (!built) out.push(`the recorded engine lacks ${f.path}`);
		else if (compared && (built.sha256 !== f.sha256 || built.size !== f.size))
			out.push(`the recorded engine's ${f.path} is not the declared file`);
	}
	if (r.engine.files.length !== decl.files.length)
		out.push("the recorded engine holds another number of files");
	return out;
}

function controlFindings(c: CandidateControls): string[] {
	const out: string[] = [];
	if (c.baseline_reasons.length > 0)
		out.push("the audit failed before the controls");
	if (c.after_reasons.length > 0)
		out.push("the audit failed after the controls were undone");
	const runs = new Map(c.controls.map((x) => [x.name, x]));
	for (const [name, reason] of Object.entries(REQUIRED_CONTROLS)) {
		const run = runs.get(name);
		if (!run) out.push(`control ${name} did not run`);
		else if (run.expected !== reason || run.reasons.join(",") !== reason)
			out.push(`control ${name} did not fail for exactly ${reason}`);
	}
	return out;
}

/**
 * Why a receipt alone is no evidence for this tree: other host inputs than
 * the tree holds, a commit, source step and bundle stamp that disagree, an
 * engine that was not admitted or differs outside its debug sections, a
 * LaunchServices record left behind, or an isolation failure. The host inputs
 * digest is what binds the receipt to the tree: the commit the root fetched
 * need not be a commit of this branch.
 */
export function rootFindings(
	r: CandidateRecord,
	current: HostInputs,
	decl: EngineDecl,
	pins: string,
	covered: Covered = null,
): string[] {
	const out = [...commitFindings(r)];
	if (r.vendored_pins_sha256 !== pins)
		out.push(
			"the root's vendored files were checked against other pins than its commit's baselines",
		);
	if (
		r.host_inputs.sha256 !== current.sha256 ||
		r.host_inputs.files !== current.files
	)
		out.push("the root was built from other host inputs than this tree holds");
	out.push(...engineRecordFindings(r, decl, covered));
	if (!/^unregistered=\d+ remaining=0$/.test(r.unregistered))
		out.push("the LaunchServices cleanup left a record");
	if (r.isolation_failures.length > 0) out.push("the root's isolation failed");
	return out;
}

/**
 * Why the committed records are no evidence for this tree: a receipt that is
 * none (`rootFindings`), an audit finding, or a control that did not fail for
 * its reason alone.
 */
export function recordFindings(input: {
	record: CandidateRecord;
	audit: { findings: unknown[]; bundle_paths: number };
	controls: CandidateControls;
	current: HostInputs;
	decl: EngineDecl;
	/** `vendoredPinsSha256` of the record's commit's baseline pins. */
	pins: string;
	/** What a holding engine shader cause covers. */
	covered?: Covered;
}): string[] {
	const { record: r, audit, controls, current, decl, pins } = input;
	const out = rootFindings(r, current, decl, pins, input.covered ?? null);
	if (audit.findings.length > 0) out.push("the audit holds findings");
	if (audit.bundle_paths !== r.bundle.files)
		out.push("the audit read another bundle than the receipt");
	out.push(...controlFindings(controls));
	return out;
}

/** The cause of each difference between the candidate map and the reference map. */
export const MAP_CAUSES: MapCause[] = [
	{
		group: "macho",
		subject: "Contents/MacOS/yen",
		field: "uuids",
		cause:
			"The linker derives the UUID from the executable's content, and each root's executable holds that root's path in its debug symbol entries, as the two reference roots' executables do (26-root-compare.ts); the host also compiles the overlay sources that changed after the reference commit, which rebuild/tracked/bundle-differences.json names with the strings they add, and links the engine library that yen-app/engine.json pins, rebuilt with the embedded-cursor and background-image-decode patches.",
	},
	{
		group: "macho",
		subject:
			"Contents/PlugIns/DockTilePlugin.plugin/Contents/MacOS/DockTilePlugin",
		field: "uuids",
		cause:
			"The linker derives the UUID from the executable's content, and the Dock tile plug-in holds its own root's path in its debug symbol entries, as it does in each reference root (26-root-compare.ts).",
	},
	{
		group: "zig.zmx",
		field: "only-reference",
		cause:
			"The candidate root does not build zmx: the bundle carries the vendored zmx binary with the digest its commit's yen-terminal/.zmx-baseline pins, so the root fetches no zmx package (CANDIDATE_DEVIATIONS in lib/candidate-root-build.ts).",
	},
];
