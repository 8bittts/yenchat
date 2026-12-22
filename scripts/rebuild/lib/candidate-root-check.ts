// The judge of the candidate root's committed records
// (`88-candidate-maps.ts`): the rules a committed receipt, audit and control
// record must meet before they count as evidence for the tree that holds them.

import { basename } from "node:path";
import { vendoredPinsSha256 } from "./build-root";
import { ENGINE_LIBRARY } from "./candidate-root";
import type { CodeDifference } from "./engine-code";
import type { Toolchain } from "./engine-shader-cause";
import type { HostInputs } from "./host-inputs";
import type { EngineDecl } from "./tracked-host";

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

/** A pinned vendored binary's copy in the root, as the audit records it. */
export interface PinnedCopy {
	/** The bundle path the copy ships at. */
	path: string;
	sha256: string;
}

/** Why the audit does not show that the root shipped the vendored binaries its commit pins. */
export function vendoredFindings(
	pins: [string, string][],
	copies: PinnedCopy[],
): string[] {
	if (pins.length === 0) return ["the commit pins no vendored binary"];
	return pins.flatMap(([path, pin]) => {
		const where = `Contents/Resources/bin/${basename(path)}`;
		const copy = copies.find((c) => c.path === where);
		if (!copy) return [`the audit records no pinned copy of ${where}`];
		return copy.sha256 === pin
			? []
			: [
					`the recorded copy of ${where} has digest ${copy.sha256}; the commit pins ${pin}`,
				];
	});
}

/**
 * Why the committed records are no evidence for this tree: a receipt that is
 * none (`rootFindings`), an audit finding, or a control that did not fail for
 * its reason alone.
 */
export function recordFindings(input: {
	record: CandidateRecord;
	audit: {
		findings: unknown[];
		bundle_paths: number;
		vendored_copies?: PinnedCopy[];
	};
	controls: CandidateControls;
	current: HostInputs;
	decl: EngineDecl;
	/** The vendor pins of the record's commit. */
	pins: [string, string][];
	/** What a holding engine shader cause covers. */
	covered?: Covered;
}): string[] {
	const { record: r, audit, controls, current, decl, pins } = input;
	const out = rootFindings(
		r,
		current,
		decl,
		vendoredPinsSha256(pins),
		input.covered ?? null,
	);
	if (audit.findings.length > 0) out.push("the audit holds findings");
	if (audit.bundle_paths !== r.bundle.files)
		out.push("the audit read another bundle than the receipt");
	out.push(...vendoredFindings(pins, audit.vendored_copies ?? []));
	out.push(...controlFindings(controls));
	return out;
}
