// The one build that is the candidate (`_docs/16-rebuild.md` → Clean-root
// builds and maps → Candidate root), read from the records its own tools wrote:
// the receipt (`86-candidate-root.ts`), the archive that `86 --pack` made of
// its bundle, and the Mach-O files of its link map (`87-candidate-audit.ts`).
// A rebuild gives other bytes, so no second build is the candidate.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, sha256 } from "../../lib/rebuild-data";
import { CANDIDATE_DIR } from "./candidate-root";
import { type BundleEntry, CANDIDATE_RECORD } from "./candidate-root-build";
import type { HostInputs } from "./host-inputs";

const APP_EXECUTABLE = "Contents/MacOS/yen";
const DIGEST = /^[0-9a-f]{64}$/;
const AUDIT = `${CANDIDATE_DIR}/audit.json`;

/**
 * The receipt of the candidate's build, or of the second build in another
 * folder (`--build 2`), which only the engine shader cause reads
 * (`lib/engine-shader-cause.ts`) and which is never the candidate.
 */
export function buildFiles(build: string | undefined): { receipt: string } {
	if (build === undefined) return { receipt: CANDIDATE_RECORD };
	if (build === "2") return { receipt: `${CANDIDATE_DIR}/root-2.json` };
	throw new Error(`no build ${build}: --build takes 2`);
}

/** The record of the archive `86 --pack` made: its digests and file count. */
export function packFile(build: string | undefined): string {
	if (build !== undefined)
		throw new Error(`build ${build} is not the candidate: it has no archive`);
	return `${CANDIDATE_DIR}/pack.json`;
}

interface BuildReceipt {
	commit: string;
	host_inputs: HostInputs;
	bundle: { manifest_sha256: string; files: number; yen_commit: string };
	bundle_manifest: BundleEntry[];
}

export interface PackRecord {
	commit: string;
	files: number;
	host_inputs: string;
	manifest_sha256: string;
	tar_sha256: string;
}

export interface CandidateBuild {
	receipt: BuildReceipt;
	pack: PackRecord;
	/** The bundle paths of the Mach-O files, from the audit's link map. */
	machos: string[];
}

/** The digests of one archive, which only count together. */
export interface CandidateIdentity {
	tar_sha256: string;
	manifest_sha256: string;
	executable_sha256: string;
	commit: string;
	host_inputs: HostInputs;
	/** `YENCommit` of the bundle's Info.plist. */
	info_commit: string;
}

/** Why the archive is not that of the receipt's bundle, or an empty list. */
export function packFindings(
	pack: PackRecord,
	receipt: Pick<BuildReceipt, "commit" | "host_inputs"> & {
		bundle: { manifest_sha256: string; files: number };
	},
): string[] {
	const facts: [boolean, string][] = [
		[
			pack.manifest_sha256 === receipt.bundle.manifest_sha256,
			"the pack's bundle manifest is not the receipt's",
		],
		[
			pack.commit === receipt.commit,
			"the pack is of another commit than the receipt",
		],
		[
			pack.host_inputs === receipt.host_inputs.sha256,
			"the pack names other host inputs than the receipt",
		],
		[
			pack.files === receipt.bundle.files,
			"the pack counts other bundle files than the receipt",
		],
		[DIGEST.test(pack.tar_sha256), "the pack names no tar digest"],
	];
	return facts.filter(([ok]) => !ok).map(([, why]) => why);
}

/** Why the records are not of one build, or an empty list. */
export function buildFindings({
	receipt,
	pack,
	machos,
}: CandidateBuild): string[] {
	const files = new Set(
		receipt.bundle_manifest.filter((e) => e.type === "file").map((e) => e.path),
	);
	return [
		...packFindings(pack, receipt),
		...(sha256(canonicalJson(receipt.bundle_manifest)) ===
		receipt.bundle.manifest_sha256
			? []
			: ["the receipt's manifest is not the digest it names"]),
		...(machos.length > 0 ? [] : ["the audit names no Mach-O file"]),
		...machos
			.filter((p) => !files.has(p))
			.map((p) => `${p}: a Mach-O file of the audit that the bundle lacks`),
	];
}

function readJson<T>(root: string, path: string): T {
	const full = join(root, path);
	if (!existsSync(full)) throw new Error(`${path} is missing`);
	return JSON.parse(readFileSync(full, "utf8")) as T;
}

/** The candidate's build. Throws when a record is missing or is of another build. */
export function readBuild(root: string): CandidateBuild {
	const build: CandidateBuild = {
		receipt: readJson(root, CANDIDATE_RECORD),
		pack: readJson(root, packFile(undefined)),
		machos: readJson<{ link_map: { path: string }[] }>(
			root,
			AUDIT,
		).link_map.map((m) => m.path),
	};
	const findings = buildFindings(build);
	if (findings.length > 0)
		throw new Error(`the candidate's records disagree: ${findings.join("; ")}`);
	return build;
}

export function identityOf({
	receipt,
	pack,
}: CandidateBuild): CandidateIdentity {
	const executable = receipt.bundle_manifest.find(
		(e) => e.path === APP_EXECUTABLE,
	)?.sha256;
	if (!executable) throw new Error("the candidate has no app executable");
	return {
		tar_sha256: pack.tar_sha256,
		manifest_sha256: pack.manifest_sha256,
		executable_sha256: executable,
		commit: receipt.commit,
		host_inputs: receipt.host_inputs,
		info_commit: receipt.bundle.yen_commit,
	};
}
