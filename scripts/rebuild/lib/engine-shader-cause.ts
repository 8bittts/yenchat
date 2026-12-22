// The build-toolchain cause of the engine library's one code difference
// (`_docs/16-rebuild.md` → Candidate root → Build toolchain): the engine
// embeds its compiled Metal shader library in `yen_zcu.o`'s `__TEXT,__const`,
// and the candidate's Metal compiler (27C47) writes other bytes for the same
// shader source than the reference's (27B52). The generator
// (`86-candidate-root.ts --shader-cause`) finds the container from its own
// header, refuses a differing byte outside it, any other member or section
// that differs, and a second build on the candidate toolchain, made in
// another folder, whose code or shader bytes are not the first build's.
// Bytes cannot prove that the two compilers' shaders draw the same picture;
// the record says so, and that proof is a rendering comparison in a running app.

import { sha256 } from "../../lib/rebuild-data";
import type { CodeDifference } from "./engine-code";

export interface Toolchain {
	xcode_build: string;
	sdk_build: string;
}

export const ENGINE_SHADER = "rebuild/build/candidate/engine-shader.json";
export const SHADER_MEMBER = "yen_zcu.o";
export const SHADER_SECTION = "__TEXT,__const";
const MAGIC = "MTLB";
/** The container's total length, a little-endian uint64 at this header offset. */
const LENGTH_FIELD = 0x10;
const HEADER = 0x58;

export interface EngineShaderCause {
	cause: string;
	not_proven: string;
	reference: Toolchain;
	host: Toolchain;
	member: string;
	section: string;
	section_size: number;
	container: { magic: string; offset: number; length: number };
	differing_bytes: number;
	first_differing: number;
	last_differing: number;
	declared_section_sha256: string;
	rebuilt_section_sha256: string;
	libraries: { declared: string; first: string; second: string };
	second_build: {
		code_differing: Record<string, string[]>;
		section_equal: boolean;
		/** The second receipt's commit and host inputs, which the generator requires to be the first's. */
		commit?: string;
		host_inputs?: string;
	};
}

const CAUSE =
	"The engine embeds its compiled Metal shader library in yen_zcu.o's __TEXT,__const. The candidate's Metal compiler writes other bytecode and function hashes for the same shader source than the reference's, inside that container only; the section's size and every other member and section are unchanged, and a second build on the candidate toolchain in another folder gives the first build's bytes.";
const NOT_PROVEN =
	"Bytes do not prove that the two compilers' shaders draw the same picture; that needs a rendering comparison of the two builds in a running app, which this record does not hold.";

/** The one embedded Metal library of a section, from its magic and its header's length field. */
export function metallibExtent(bytes: Buffer): {
	offset: number;
	length: number;
} {
	const found: { offset: number; length: number }[] = [];
	for (
		let at = bytes.indexOf(MAGIC, 0, "latin1");
		at >= 0;
		at = bytes.indexOf(MAGIC, at + 1, "latin1")
	) {
		if (at + HEADER > bytes.length) continue;
		const length = Number(bytes.readBigUInt64LE(at + LENGTH_FIELD));
		if (length >= HEADER && at + length <= bytes.length)
			found.push({ offset: at, length });
	}
	if (found.length !== 1)
		throw new Error(
			`no embedded Metal library: ${found.length} containers fit the section`,
		);
	return found[0] as { offset: number; length: number };
}

const shaderOnly = (code: CodeDifference) =>
	code.members_only_one_side === 0 &&
	JSON.stringify(code.differing) ===
		JSON.stringify({ [SHADER_SECTION]: [SHADER_MEMBER] });

/** The cause, from the declared, first and second builds' shader sections and code comparisons. */
export function shaderCauseRecord(input: {
	declaredSection: Buffer;
	rebuiltSection: Buffer;
	secondSection: Buffer;
	declaredToRebuilt: CodeDifference;
	rebuiltToSecond: CodeDifference;
	libraries: { declared: string; first: string; second: string };
	reference: Toolchain;
	host: Toolchain;
}): EngineShaderCause {
	const a = input.declaredSection;
	const b = input.rebuiltSection;
	if (!shaderOnly(input.declaredToRebuilt))
		throw new Error(
			`the rebuilt engine library differs outside ${SHADER_MEMBER} ${SHADER_SECTION}: ${JSON.stringify(input.declaredToRebuilt.differing)}`,
		);
	if (a.length !== b.length) throw new Error("the sections have other sizes");
	const x = metallibExtent(a);
	const y = metallibExtent(b);
	const differing: number[] = [];
	for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) differing.push(i);
	const inside = (i: number, e: { offset: number; length: number }) =>
		i >= e.offset && i < e.offset + e.length;
	if (differing.some((i) => !inside(i, x) || !inside(i, y)))
		throw new Error("a differing byte lies outside the embedded Metal library");
	const again = input.rebuiltToSecond;
	if (
		Object.keys(again.differing).length > 0 ||
		again.members_only_one_side !== 0 ||
		!b.equals(input.secondSection)
	)
		throw new Error("the second build's code differs from the first build's");
	return {
		cause: CAUSE,
		not_proven: NOT_PROVEN,
		reference: input.reference,
		host: input.host,
		member: SHADER_MEMBER,
		section: SHADER_SECTION,
		section_size: b.length,
		container: { magic: MAGIC, offset: y.offset, length: y.length },
		differing_bytes: differing.length,
		first_differing: differing[0] ?? -1,
		last_differing: differing.at(-1) ?? -1,
		declared_section_sha256: `sha256:${sha256(a)}`,
		rebuilt_section_sha256: `sha256:${sha256(b)}`,
		libraries: input.libraries,
		second_build: { code_differing: {}, section_equal: true },
	};
}

const samePair = (a: Toolchain, b: Toolchain) =>
	a.xcode_build === b.xcode_build && a.sdk_build === b.sdk_build;

/** Why the recorded cause does not hold, or null. */
function notHolding(
	r: EngineShaderCause,
	libraries: { declared: string; first: string; second?: string | undefined },
	toolchains: { reference: Toolchain; host: Toolchain },
): string | null {
	if (!samePair(r.reference, toolchains.reference))
		return "the recorded reference toolchain is not the reference record's";
	if (!samePair(r.host, toolchains.host))
		return "the recorded candidate toolchain is not the pinned one";
	if (r.libraries.declared !== libraries.declared)
		return "the recorded declared library is not the one yen-app/engine.json declares";
	if (r.libraries.first !== libraries.first)
		return "the recorded first library is not the one the receipt names";
	if (!r.libraries.second) return "the record names no second build's library";
	if (libraries.second !== undefined && r.libraries.second !== libraries.second)
		return "the recorded second library is not the one the second receipt names";
	const { offset, length } = r.container;
	if (
		r.member !== SHADER_MEMBER ||
		r.section !== SHADER_SECTION ||
		r.differing_bytes < 1 ||
		r.first_differing < offset ||
		r.last_differing >= offset + length
	)
		return "the recorded difference is not bounded to the embedded Metal library";
	if (
		Object.keys(r.second_build.code_differing).length > 0 ||
		!r.second_build.section_equal
	)
		return "the second build did not give the first build's bytes";
	return null;
}

/** The section and member the cause covers when it holds, and why it does not otherwise. */
export function shaderCauseFindings(
	record: EngineShaderCause | null,
	libraries: { declared: string; first: string; second?: string | undefined },
	toolchains: { reference: Toolchain; host: Toolchain },
): { covered: { section: string; member: string } | null; findings: string[] } {
	if (!record) return { covered: null, findings: [] };
	const why = notHolding(record, libraries, toolchains);
	return why
		? {
				covered: null,
				findings: [`the engine shader cause does not hold: ${why}`],
			}
		: {
				covered: { section: SHADER_SECTION, member: SHADER_MEMBER },
				findings: [],
			};
}
