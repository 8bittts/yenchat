// The one build-toolchain cause, read for every judge that meets a file it
// covers (`_docs/16-rebuild.md` → Tracked host → Build toolchain). The cause
// lives in `rebuild/tracked/bundle-differences.json`, 57 judges it against the
// snapshot, and a judge elsewhere reads it here instead of keeping a list of
// its own. It covers a file of another record only when that record's bytes
// are the bytes the snapshot judged.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	DIFFERENCES_FILE,
	type Recorded,
	SNAPSHOT_FILE,
	type Snapshot,
	toolchainCauseFindings,
} from "../57-host-bundle";
import { CANDIDATE_RECORD } from "./candidate-root-build";
import {
	type PathFacts,
	type Toolchain,
	type ToolchainCause,
	type ToolchainFacts,
	valueDigest,
} from "./toolchain-cause";

export interface BundleToolchain {
	key: string;
	cause: ToolchainCause;
	/** Every way the cause does not hold: for the snapshot (57) or for the candidate root's toolchain. */
	findings: string[];
	/** The snapshot's facts of the host (tracked host build) and the reference. */
	facts: ToolchainFacts;
	/** The snapshot's property-list keys, by side and path. */
	plists: Record<"host" | "reference", Record<string, Record<string, string>>>;
}

const SEAL_SUFFIX = "_CodeSignature/CodeResources";

function json<T>(root: string, path: string): T {
	return JSON.parse(readFileSync(join(root, path), "utf8")) as T;
}

const plistsOf = (entries: Snapshot["host"]) =>
	Object.fromEntries(
		entries.flatMap((e) => (e.plist_keys ? [[e.path, e.plist_keys]] : [])),
	);

/** The recorded toolchain cause, judged; null when the records hold none or are absent. More than one throws. */
export function readBundleToolchain(root: string): BundleToolchain | null {
	// No record of the cause covers nothing, so every judge keeps its findings.
	if (!existsSync(join(root, DIFFERENCES_FILE))) return null;
	const listed = json<{ differences: Recorded[] }>(
		root,
		DIFFERENCES_FILE,
	).differences.filter((r) => r.toolchain);
	if (listed.length > 1)
		throw new Error(`${DIFFERENCES_FILE} holds more than one toolchain cause`);
	const entry = listed[0];
	if (!entry?.toolchain) return null;
	const snap = json<Snapshot>(root, SNAPSHOT_FILE);
	const built = json<{ toolchain?: Toolchain }>(
		root,
		CANDIDATE_RECORD,
	).toolchain;
	const host = entry.toolchain.host;
	const findings = toolchainCauseFindings(root, snap, [entry]);
	if (
		built?.xcode_build !== host.xcode_build ||
		built?.sdk_build !== host.sdk_build
	)
		findings.push(
			`${entry.key}: the candidate root was built with ${built?.xcode_build}/${built?.sdk_build}, not the cause's host toolchain ${host.xcode_build}/${host.sdk_build}`,
		);
	return {
		key: entry.key,
		cause: entry.toolchain,
		findings,
		facts: snap.toolchain_facts ?? { host: {}, reference: {} },
		plists: { host: plistsOf(snap.host), reference: plistsOf(snap.reference) },
	};
}

/**
 * The keys of one property list that differ between a candidate and a
 * reference, split into those the cause covers (listed for this path, at the
 * cause's value on each side) and the rest. A cause that does not hold
 * covers nothing.
 */
export function plistToolchainKeys(
	t: BundleToolchain | null | undefined,
	path: string,
	candidate: Record<string, string>,
	reference: Record<string, string>,
): { covered: string[]; uncovered: string[] } {
	const listed = t && t.findings.length === 0 ? t.cause.plist[path] : undefined;
	const covered: string[] = [];
	const uncovered: string[] = [];
	for (const k of [
		...new Set([...Object.keys(candidate), ...Object.keys(reference)]),
	].sort()) {
		if (candidate[k] === reference[k]) continue;
		const v = listed?.[k];
		if (
			v &&
			candidate[k] === valueDigest(v.host) &&
			reference[k] === valueDigest(v.reference)
		)
			covered.push(k);
		else uncovered.push(k);
	}
	return { covered, uncovered };
}

/** The cause's files inside a bundle folder (`…/Contents/`), relative to it. */
function coveredInside(c: ToolchainCause, folder: string): string[] {
	return [
		...new Set([
			...Object.keys(c.plist),
			...Object.keys(c.catalog_header),
			...Object.keys(c.json),
		]),
	]
		.filter((p) => p.startsWith(folder))
		.map((p) => p.slice(folder.length))
		.sort();
}

function inScope(c: ToolchainCause, path: string): boolean {
	if (path.endsWith(`/${SEAL_SUFFIX}`))
		return coveredInside(c, path.slice(0, -SEAL_SUFFIX.length)).length > 0;
	return path in c.plist || path in c.catalog_header || path in c.json;
}

function bindingFindings(
	path: string,
	facts: { host?: PathFacts | undefined; reference?: PathFacts | undefined },
	release: string | null,
	candidate: string | null,
): string[] {
	const out: string[] = [];
	if (!facts.host?.file_sha256 || facts.host.file_sha256 !== candidate)
		out.push(
			`${path}: the candidate's bytes are not the ones the snapshot judged`,
		);
	if (!facts.reference?.file_sha256 || facts.reference.file_sha256 !== release)
		out.push(
			`${path}: the release's bytes are not the ones the snapshot judged`,
		);
	return out;
}

function plistFileFindings(t: BundleToolchain, path: string): string[] {
	const host = t.plists.host[path] ?? {};
	const reference = t.plists.reference[path] ?? {};
	const { covered, uncovered } = plistToolchainKeys(t, path, host, reference);
	const listed = Object.keys(t.cause.plist[path] ?? {}).sort();
	return [
		...uncovered.map(
			(k) => `${path}: ${k} differs and the cause does not cover it`,
		),
		...listed
			.filter((k) => !covered.includes(k))
			.map((k) => `${path}: ${k} is listed and does not differ as listed`),
	];
}

function sealFindings(t: BundleToolchain, path: string): string[] {
	const h = t.facts.host[path]?.seals;
	const r = t.facts.reference[path]?.seals;
	if (!h || !r) return [`${path}: the snapshot holds no seal facts`];
	if (h.rest_sha256 !== r.rest_sha256)
		return [`${path}: a rule or another part than the sealed entries differs`];
	const name = (k: string) => k.slice(k.indexOf(":") + 1);
	const sealed = new Set([
		...Object.keys(h.entries),
		...Object.keys(r.entries),
	]);
	const differ = [
		...new Set(
			[...sealed].filter((k) => h.entries[k] !== r.entries[k]).map(name),
		),
	].sort();
	const names = new Set([...sealed].map(name));
	const covered = coveredInside(
		t.cause,
		path.slice(0, -SEAL_SUFFIX.length),
	).filter((p) => names.has(p));
	return differ.join("\n") === covered.join("\n")
		? []
		: [
				`${path}: the sealed entries that differ are ${JSON.stringify(differ)}, not the covered ${JSON.stringify(covered)}`,
			];
}

/**
 * Whether the cause covers a file whose release and candidate digests
 * differ: null when the file is outside its scope, else every reason it does
 * not. A covered file must have the bytes the snapshot judged on each side;
 * a property list must differ in exactly the listed keys at the listed
 * values; a bundle's CodeResources must differ only in the entries of the
 * covered files it seals, with every other entry and rule equal.
 */
export function fileToolchainFindings(
	t: BundleToolchain,
	path: string,
	release: string | null,
	candidate: string | null,
): string[] | null {
	if (!inScope(t.cause, path)) return null;
	if (t.findings.length > 0) return t.findings;
	const binding = bindingFindings(
		path,
		{ host: t.facts.host[path], reference: t.facts.reference[path] },
		release,
		candidate,
	);
	if (binding.length > 0) return binding;
	if (path.endsWith(`/${SEAL_SUFFIX}`)) return sealFindings(t, path);
	if (path in t.cause.plist) return plistFileFindings(t, path);
	// A catalog or an App Intents file: 57 judged these bytes under the cause.
	return [];
}
