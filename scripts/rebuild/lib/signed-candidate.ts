// The candidate that the guest runs install: the one copy of the candidate
// archive that the release identity signed (`_docs/16-rebuild.md` → Candidate
// root → Signed copy). `09-signed-candidate.ts` makes it and writes its
// receipt, and `signedCandidate` gives its digests to every guest reader.
//
// The receipt proves the copy from the committed records of the archive it was
// made of: with the receipt's changed files put into the archive's manifest,
// the manifest has the copy's digest, so every other path is byte-equal. A
// changed file is a Mach-O file, equal without its signature, or a signature
// record.
//
// The repository is public: the receipt states that the team and the
// designated requirement are the release's, and never their value.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, sha256 } from "../../lib/rebuild-data";
import {
	type AdmittedBuild,
	admittedBuilds,
	type CandidateBuild,
	identityOf,
	readFirstBuild,
	readLaterBuilds,
} from "./candidate-builds";
import type { StrippedFile } from "./candidate-gates-strip";
import { CANDIDATE_DIR } from "./candidate-root";
import type { BundleEntry } from "./candidate-root-build";
import {
	type CodeItem,
	codeItems,
	signDifferences,
	signFindings,
} from "./host-exit-sign";
import type { SandboxFacts, Verified } from "./signed-candidate-run";

export const SIGNED_RECEIPT = `${CANDIDATE_DIR}/signed.json`;
const APP_EXECUTABLE = "Contents/MacOS/yen";
const DIGEST = /^[0-9a-f]{64}$/;

/** The files a release strips before it signs; `09 --check` compares them with the release's own list. */
export const STRIPPED = [
	APP_EXECUTABLE,
	"Contents/PlugIns/DockTilePlugin.plugin/Contents/MacOS/DockTilePlugin",
];

export interface ChangedFile {
	path: string;
	kind: "macho" | "signature";
	size: number;
	sha256: string;
	/** A Mach-O file without its signature (`57-host-bundle.ts`). */
	unsigned_masked_sha256?: string | undefined;
}

/** A code item whose team and requirement are named only by whose they are. */
export interface SignedItem extends Omit<CodeItem, "team" | "requirement"> {
	team: "release" | "none" | "other";
	requirement: "release" | "other";
}

export interface SignedReceipt {
	evidence: "executed";
	/** The ad hoc archive the copy was made of. */
	source: Pick<
		AdmittedBuild,
		"tar_sha256" | "manifest_sha256" | "commit" | "host_inputs"
	>;
	archive: { tar_sha256: string; manifest_sha256: string };
	signature: {
		kind: "Developer ID" | "ad hoc" | "other";
		secure_timestamps: number;
	};
	changed: ChangedFile[];
	strip: (StrippedFile & { unsigned_masked_sha256: string })[];
	/** One digest over every path's mode, before and after. */
	modes: { source: string; archive: string };
	items: SignedItem[];
	/** The code items in the order in which the release's phase signed them; "" is the app. */
	order: string[];
	codesign: { calls: number; signatures: number; limit_seconds: number };
	verified: Verified;
	sandbox: SandboxFacts;
	launch_services: { unregistered: number; remaining: number };
}

// --------------------------------------------------------------- derivation

const same = (a: unknown, b: unknown): boolean =>
	canonicalJson(a) === canonicalJson(b);

/** The manifest of the copy: the archive's, with each changed file in its place. */
export function signedManifest(
	manifest: BundleEntry[],
	changed: ChangedFile[],
): BundleEntry[] {
	const by = new Map(changed.map((c) => [c.path, c]));
	return manifest.map((e) => {
		const c = by.get(e.path);
		return c && e.type === "file"
			? { path: e.path, type: e.type, size: c.size, sha256: c.sha256 }
			: e;
	});
}

/** What a Mach-O file of the copy must be without its signature. */
function unsignedWant(path: string, r: SignedReceipt, b: CandidateBuild) {
	return STRIPPED.includes(path)
		? r.strip.find((s) => s.path === path)?.unsigned_masked_sha256
		: b.bundle.entries.find((e) => e.path === path)?.unsigned_masked_sha256;
}

/** Why one changed file is not an admitted change of the built file. */
function changeFindings(
	c: ChangedFile,
	r: SignedReceipt,
	b: CandidateBuild,
): string[] {
	const type = b.bundle.entries.find((e) => e.path === c.path)?.type;
	const built = b.receipt.bundle_manifest.find((e) => e.path === c.path);
	const out: string[] = [];
	if (!["macho", "signature"].includes(c.kind) || type !== c.kind)
		out.push("a changed file of no admitted kind");
	if (built?.sha256 === c.sha256) out.push("listed as changed and equal");
	const want = unsignedWant(c.path, r, b);
	if (c.kind === "macho" && (!want || c.unsigned_masked_sha256 !== want))
		out.push("differs without its signature");
	return out.map((f) => `${c.path}: ${f}`);
}

function changedFindings(r: SignedReceipt, b: CandidateBuild): string[] {
	const paths = r.changed.map((c) => c.path);
	return [
		...r.changed.flatMap((c) => changeFindings(c, r, b)),
		...paths
			.filter((p, i) => paths.indexOf(p) !== i)
			.map((p) => `${p}: listed twice`),
		...b.bundle.entries
			.filter((e) => e.type === "macho" && !paths.includes(e.path))
			.map((e) => `${e.path}: not signed again`),
	];
}

function stripFindings(r: SignedReceipt, b: CandidateBuild): string[] {
	if (!same(r.strip.map((s) => s.path).sort(), [...STRIPPED].sort()))
		return ["the stripped files are not the two a release strips"];
	return r.strip.flatMap(({ path, before, after }) => {
		const built = b.receipt.bundle_manifest.find((e) => e.path === path);
		const ok =
			before.sha256 === built?.sha256 &&
			before.uuid !== "" &&
			after.uuid === before.uuid &&
			before.functions > 0 &&
			after.functions === before.functions &&
			before.paths > 0 &&
			after.paths === 0;
		return ok ? [] : [`${path}: not the release's strip of the built file`];
	});
}

/** A nested item must be signed before each bundle that seals it. */
function orderFindings(r: SignedReceipt, b: CandidateBuild): string[] {
	const want = codeItems(
		b.bundle.entries.filter((e) => e.type === "macho").map((e) => e.path),
	);
	const out: string[] = [];
	if (!same([...r.order].sort(), want))
		out.push("the signed items are not the bundle's code items, each once");
	if (!same(r.items.map((i) => i.path).sort(), want))
		out.push("the read items are not the bundle's code items, each once");
	r.order.forEach((outer, at) => {
		const late = r.order
			.slice(at + 1)
			.filter((p) => outer === "" || p.startsWith(`${outer}/`));
		for (const p of late)
			out.push(`${p}: signed after ${outer || "the app"}, which seals it`);
	});
	return out;
}

const STATED: [string, (r: SignedReceipt) => boolean][] = [
	["the receipt is not of an executed run", (r) => r.evidence === "executed"],
	[
		"the copy's archive has no digest of its own",
		(r) =>
			DIGEST.test(r.archive.tar_sha256) &&
			r.archive.tar_sha256 !== r.source.tar_sha256,
	],
	[
		"a file mode changed",
		(r) => DIGEST.test(r.modes.source) && r.modes.archive === r.modes.source,
	],
	[
		"a signature has a secure timestamp, which only Apple gives",
		(r) => r.signature.secure_timestamps === 0,
	],
	[
		"the calls are not one signature for each item with a time limit",
		(r) =>
			r.codesign.signatures === r.order.length &&
			r.codesign.calls > r.codesign.signatures &&
			r.codesign.limit_seconds > 0,
	],
	["the signature is invalid after unpacking", (r) => r.verified.unpacked],
	["the signature is invalid on an HFS+ image", (r) => r.verified.hfs_image],
	[
		"the signature is invalid after a copy from the image",
		(r) => r.verified.copied_from_image,
	],
	["the sandbox did not refuse the network", (r) => r.sandbox.network_refused],
	[
		"the sandbox did not refuse a tool that asks Apple",
		(r) => r.sandbox.apple_tools_refused,
	],
	[
		"the sandbox did not refuse a write outside the scratch folder",
		(r) => r.sandbox.write_refused,
	],
	[
		"a LaunchServices record of the scratch folder is left",
		(r) => r.launch_services.remaining === 0,
	],
];

/** Why the receipt does not prove that the copy is `build` signed again, whoever signed it. */
export function derivationFindings(
	r: SignedReceipt,
	build: CandidateBuild,
): string[] {
	const source = {
		tar_sha256: build.bundle.tar_sha256,
		manifest_sha256: build.receipt.bundle.manifest_sha256,
		commit: build.receipt.commit,
		host_inputs: build.receipt.host_inputs,
	};
	const manifest = signedManifest(build.receipt.bundle_manifest, r.changed);
	return [
		...(same(r.source, source) ? [] : ["made of another archive"]),
		...(sha256(canonicalJson(manifest)) === r.archive.manifest_sha256
			? []
			: ["a path outside the changed files differs"]),
		...changedFindings(r, build),
		...stripFindings(r, build),
		...orderFindings(r, build),
		...STATED.filter(([, ok]) => ok(r) !== true).map(([why]) => why),
	];
}

/** Why the copy does not carry the release's identity and hardened runtime throughout. */
export function identityFindings(r: SignedReceipt): string[] {
	const out: string[] = [];
	if (r.signature.kind !== "Developer ID")
		out.push(`the copy's signature is ${r.signature.kind}, not Developer ID`);
	for (const i of r.items) {
		const name = i.path || "the app";
		if (i.signature !== "developer-id" || i.team !== "release")
			out.push(`${name}: not signed by the release's team`);
		if (i.flags !== "runtime")
			out.push(`${name}: the flags are ${i.flags}, not the hardened runtime`);
	}
	return out;
}

// --------------------------------------------------------- the 1.313 release

const asRelease = (i: CodeItem): CodeItem => ({
	...i,
	team: "release",
	requirement: "release",
});

/** The public form of an item, with its team and requirement compared with the release's in memory. */
export function publicItem(
	i: CodeItem,
	release: CodeItem | undefined,
): SignedItem {
	const ofRelease = i.team === release?.team ? "release" : "other";
	return {
		...i,
		team: i.team === "none" ? "none" : ofRelease,
		requirement: i.requirement === release?.requirement ? "release" : "other",
	};
}

/** Every difference between the copy's signatures and those of the published release. */
export function releaseDifferences(r: SignedReceipt, release: CodeItem[]) {
	return signDifferences(r.items, release.map(asRelease));
}

/** The same as a finding each: no difference has a cause, because the same phase signed both. */
export function releaseFindings(
	r: SignedReceipt,
	release: CodeItem[],
): string[] {
	if (release.length === 0) return ["no signature of the release to compare"];
	return signFindings(releaseDifferences(r, release), []);
}

// ------------------------------------------------------------ guest readers

export function readReceipt(root: string): SignedReceipt {
	const path = join(root, SIGNED_RECEIPT);
	if (!existsSync(path))
		throw new Error(
			`${SIGNED_RECEIPT} is missing: 09-signed-candidate.ts makes the copy the guest runs install`,
		);
	return JSON.parse(readFileSync(path, "utf8")) as SignedReceipt;
}

/** The build of `builds` whose archive has this digest. */
function buildOf(builds: CandidateBuild[], tarSha256: string): CandidateBuild {
	const build = builds.find((b) => b.bundle.tar_sha256 === tarSha256);
	if (!build)
		throw new Error("the archive is not that of an admitted candidate build");
	return build;
}

/** The admitted build under `root` whose archive has this digest; throws when a build of the tree is not the candidate. */
export function buildOfTar(
	root: string,
	tarSha256: string,
): { build: CandidateBuild; identity: AdmittedBuild } {
	admittedBuilds(root);
	const builds = [readFirstBuild(root), ...readLaterBuilds(root)];
	const build = buildOf(builds, tarSha256);
	return { build, identity: identityOf(build) };
}

/** The digests of the copy that a proven receipt names. */
export function copyOf(r: SignedReceipt, of: AdmittedBuild): AdmittedBuild {
	const executable = r.changed.find((c) => c.path === APP_EXECUTABLE)?.sha256;
	if (!executable) throw new Error("the receipt names no app executable");
	return { ...of, ...r.archive, executable_sha256: executable };
}

/** The copy the tree's receipt names, proven from one of `builds`, which the caller has admitted. */
export function copyOfBuilds(
	root: string,
	builds: CandidateBuild[],
): AdmittedBuild {
	const r = readReceipt(root);
	const build = buildOf(builds, r.source.tar_sha256);
	const findings = [...derivationFindings(r, build), ...identityFindings(r)];
	if (findings.length > 0)
		throw new Error(`${SIGNED_RECEIPT}: ${findings.join("; ")}`);
	return copyOf(r, identityOf(build));
}

/**
 * The candidate of every guest run: the signed copy that the receipt names.
 * Throws when the receipt is missing or does not prove the copy, so no guest
 * record of another archive stands.
 */
export function signedCandidate(root: string): AdmittedBuild {
	admittedBuilds(root);
	return copyOfBuilds(root, [readFirstBuild(root), ...readLaterBuilds(root)]);
}
