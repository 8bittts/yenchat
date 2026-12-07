// Compare the bundles of two clean roots file by file (`_docs/16-rebuild.md` →
// Clean-root builds and maps). Only one root fits on disk at a time, so each
// root's bundle is first recorded as a per-file manifest, and two manifests
// are compared. A Mach-O file is recorded by the digest of a scratch copy with
// its code signature removed, and each _CodeSignature/CodeResources is set
// aside, so a difference that remains is a build difference.

import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	lstatSync,
	mkdtempSync,
	readFileSync,
	readlinkSync,
	rmSync,
} from "node:fs";
import { join } from "node:path";
import { sha256 } from "../../lib/rebuild-data";
import { bundlePaths } from "./build-audit";
import { machoFiles } from "./build-maps";

export interface BundleEntry {
	path: string;
	type: "dir" | "link" | "file" | "macho" | "plist" | "signature";
	/** Symlink target. */
	target?: string | undefined;
	/** Content digest; for a Mach-O file, of the copy with its signature removed. */
	sha256?: string | undefined;
	/** Mach-O UUIDs by architecture. */
	uuids?: string | undefined;
	/** Whether the file holds its own root's absolute path. */
	embeds_root?: boolean | undefined;
	/** For a JSON file, the digest of its form with object keys and array elements sorted. */
	json_order_free_sha256?: string | undefined;
	/** A property list as plutil's JSON form. */
	plist?: Record<string, unknown> | undefined;
}

export interface FileDifference {
	path: string;
	kind: "only-a" | "only-b" | "macho" | "plist" | "symlink" | "file" | "type";
	why: string;
}

export interface BundleComparison {
	paths: number;
	files_compared: number;
	equal: number;
	signature_files: string[];
	differing: FileDifference[];
}

/** The signature files a code signature writes, which two signings never share. */
export function isSignatureFile(path: string): boolean {
	return /(^|\/)_CodeSignature\/CodeResources$/.test(path);
}

function strippedDigest(full: string, scratch: string): string {
	const dir = mkdtempSync(join(scratch, "strip-"));
	const copy = join(dir, "file");
	copyFileSync(full, copy);
	const r = spawnSync("codesign", ["--remove-signature", copy], {
		encoding: "utf8",
	});
	if (r.status !== 0)
		throw new Error(`codesign --remove-signature failed: ${r.stderr}`);
	const digest = sha256(readFileSync(copy));
	rmSync(dir, { recursive: true, force: true });
	return digest;
}

function uuidsOf(full: string): string {
	const r = spawnSync("dwarfdump", ["--uuid", full], { encoding: "utf8" });
	return [...(r.stdout ?? "").matchAll(/UUID: ([0-9A-F-]+) \((\w+)\)/g)]
		.map((m) => `${m[2]}:${m[1]}`)
		.sort()
		.join(",");
}

function plistJson(full: string): Record<string, unknown> | undefined {
	const r = spawnSync("plutil", ["-convert", "json", "-o", "-", full], {
		encoding: "utf8",
	});
	return r.status === 0
		? (JSON.parse(r.stdout) as Record<string, unknown>)
		: undefined;
}

function rootSpellings(root: string): Buffer[] {
	const out = new Set([root]);
	for (const p of [...out]) {
		if (p.startsWith("/private/")) out.add(p.slice("/private".length));
		else out.add(`/private${p}`);
	}
	return [...out].map((p) => Buffer.from(p));
}

function fileEntry(
	path: string,
	full: string,
	ctx: { machos: Set<string>; scratch: string; needles: Buffer[] },
): BundleEntry {
	const data = readFileSync(full);
	const embeds_root = ctx.needles.some((n) => data.includes(n));
	if (ctx.machos.has(path))
		return {
			path,
			type: "macho",
			sha256: strippedDigest(full, ctx.scratch),
			uuids: uuidsOf(full),
			embeds_root,
		};
	const plist = path.endsWith(".plist") ? plistJson(full) : undefined;
	return {
		path,
		type: plist ? "plist" : "file",
		sha256: sha256(data),
		embeds_root,
		json_order_free_sha256: plist
			? undefined
			: orderFreeJsonDigest(data.toString("utf8")),
		plist,
	};
}

function orderFree(v: unknown): unknown {
	if (Array.isArray(v))
		return v
			.map((x) => JSON.stringify(orderFree(x)))
			.sort()
			.map((x) => JSON.parse(x));
	if (v && typeof v === "object")
		return Object.fromEntries(
			Object.keys(v)
				.sort()
				.map((k) => [k, orderFree((v as Record<string, unknown>)[k])]),
		);
	return v;
}

/**
 * The digest of a JSON text with object keys and every array's elements
 * sorted, or undefined when the text is not JSON. Two files with the same
 * digest differ at most in element order (a flat key-value list could also
 * swap which value follows which key; the digest does not see that).
 */
export function orderFreeJsonDigest(text: string): string | undefined {
	try {
		return sha256(JSON.stringify(orderFree(JSON.parse(text))));
	} catch {
		return undefined;
	}
}

/** Record every path of a bundle for a later comparison with another root's. */
export function bundleManifest(
	bundle: string,
	root: string,
	scratch: string,
): BundleEntry[] {
	const paths = bundlePaths(bundle);
	const ctx = {
		machos: new Set(machoFiles(bundle, paths)),
		scratch,
		needles: rootSpellings(root),
	};
	return paths.map((path): BundleEntry => {
		const full = join(bundle, path);
		const st = lstatSync(full);
		if (st.isSymbolicLink())
			return { path, type: "link", target: readlinkSync(full) };
		if (st.isDirectory()) return { path, type: "dir" };
		if (isSignatureFile(path)) return { path, type: "signature" };
		return fileEntry(path, full, ctx);
	});
}

/** Top-level keys whose values differ between two property lists. */
export function plistKeyDifferences(
	x: Record<string, unknown>,
	y: Record<string, unknown>,
): string[] {
	return [...new Set([...Object.keys(x), ...Object.keys(y)])]
		.filter((k) => JSON.stringify(x[k]) !== JSON.stringify(y[k]))
		.sort();
}

function contentWhy(a: BundleEntry, b: BundleEntry): FileDifference | null {
	if (a.sha256 === b.sha256) return null;
	const path = a.path;
	if (a.type === "plist" && b.type === "plist")
		return {
			path,
			kind: "plist",
			why: `keys differ: ${plistKeyDifferences(a.plist ?? {}, b.plist ?? {}).join(", ")}`,
		};
	if (a.type === "macho") {
		const why =
			a.embeds_root || b.embeds_root
				? "embeds its own root's absolute path"
				: a.uuids === b.uuids
					? "same UUIDs; bytes outside the signature differ"
					: "different UUIDs: the linked code differs";
		return { path, kind: "macho", why };
	}
	return { path, kind: "file", why: fileWhy(a, b) };
}

function entryDifference(
	a: BundleEntry,
	b: BundleEntry,
): FileDifference | null {
	if (a.type !== b.type)
		return {
			path: a.path,
			kind: "type",
			why: `${a.type} in a, ${b.type} in b`,
		};
	if (a.type === "link")
		return a.target === b.target
			? null
			: { path: a.path, kind: "symlink", why: "targets differ" };
	if (a.type === "dir" || a.type === "signature") return null;
	return contentWhy(a, b);
}

/** Compare two recorded bundles path by path. */
export function compareManifests(
	a: BundleEntry[],
	b: BundleEntry[],
): BundleComparison {
	const byB = new Map(b.map((e) => [e.path, e]));
	const inA = new Set(a.map((e) => e.path));
	const differing: FileDifference[] = [
		...a
			.filter((e) => !byB.has(e.path))
			.map((e) => ({
				path: e.path,
				kind: "only-a" as const,
				why: "only in root a",
			})),
		...b
			.filter((e) => !inA.has(e.path))
			.map((e) => ({
				path: e.path,
				kind: "only-b" as const,
				why: "only in root b",
			})),
	];
	let compared = 0;
	let equal = 0;
	for (const ea of a) {
		const eb = byB.get(ea.path);
		if (!eb) continue;
		const content = !["dir", "link", "signature"].includes(ea.type);
		const d = entryDifference(ea, eb);
		if (content) compared++;
		if (d) differing.push(d);
		else if (content) equal++;
	}
	return {
		paths: new Set([...inA, ...byB.keys()]).size,
		files_compared: compared,
		equal,
		signature_files: a.filter((e) => e.type === "signature").map((e) => e.path),
		differing: differing.sort((x, y) => x.path.localeCompare(y.path)),
	};
}

function fileWhy(a: BundleEntry, b: BundleEntry): string {
	if (a.embeds_root || b.embeds_root)
		return "embeds its own root's absolute path";
	if (
		a.json_order_free_sha256 !== undefined &&
		a.json_order_free_sha256 === b.json_order_free_sha256
	)
		return "JSON equal except for the order of array elements";
	return "content differs";
}
