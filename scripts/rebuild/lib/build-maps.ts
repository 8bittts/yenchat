// The dependency map and the link map of a built root (`_docs/16-rebuild.md` →
// Clean-root builds and maps), read from the root's own files and from the
// Mach-O tools, and the declared link map and resource list of the reference
// release (rebuild/captures).

import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { type Row, sha256 } from "../../lib/rebuild-data";
import type { AuditFinding, DeclaredMacho, MachoFacts } from "./build-audit";
import { mustRun } from "./host";

const MACHO_MAGIC = new Set([0xfeedfacf, 0xcffaedfe, 0xcafebabe, 0xbebafeca]);

/** Bundle files (not symlinks) that start with a Mach-O or universal magic number. */
export function machoFiles(bundle: string, paths: string[]): string[] {
	return paths.filter((p) => {
		const full = join(bundle, p);
		try {
			if (!lstatSync(full).isFile()) return false;
			const fd = readFileSync(full, { flag: "r" }).subarray(0, 4);
			return fd.length === 4 && MACHO_MAGIC.has(fd.readUInt32BE(0));
		} catch {
			return false;
		}
	});
}

/** Architectures, linked libraries, rpaths and UUIDs of one Mach-O file. */
export function machoFacts(bundle: string, path: string): MachoFacts {
	const full = join(bundle, path);
	const archs = mustRun("lipo", ["-archs", full]).trim().split(" ").sort();
	const linked = new Set<string>();
	const rpaths = new Set<string>();
	for (const arch of archs) {
		const lines = mustRun("otool", ["-arch", arch, "-L", full])
			.split("\n")
			.slice(1);
		for (const line of lines) {
			const m =
				/^\s+(\S.*?) \(compatibility version [^,]+, current version ([^)]+)\)/.exec(
					line,
				);
			if (m) linked.add(`${m[1]} ${m[2]}`);
		}
		const load = mustRun("otool", ["-arch", arch, "-l", full]);
		for (const m of load.matchAll(
			/cmd LC_RPATH\n\s+cmdsize \d+\n\s+path (\S+)/g,
		))
			if (m[1]) rpaths.add(m[1]);
	}
	const uuids = [
		...mustRun("dwarfdump", ["--uuid", full]).matchAll(
			/UUID: ([0-9A-F-]+) \((\w+)\)/g,
		),
	]
		.map((m) => ({ arch: m[2] as string, uuid: m[1] as string }))
		.sort((a, b) => a.arch.localeCompare(b.arch));
	const missing = archs.filter((a) => !uuids.some((u) => u.arch === a));
	if (missing.length > 0)
		throw new Error(`${path}: no UUID for ${missing.join(", ")}`);
	return {
		path,
		archs,
		linked: [...linked].sort(),
		rpaths: [...rpaths].sort(),
		uuids,
	};
}

/** Copied, prebuilt Mach-O files whose UUID must equal the release's. */
export function prebuiltPath(path: string): boolean {
	return (
		path.startsWith("Contents/Frameworks/Sparkle.framework/") ||
		path.startsWith("Contents/Resources/bin/")
	);
}

interface CapturedMacho {
	path: string;
	linked: string[];
	uuids: { arch: string; uuid: string }[];
}

/** The release's Mach-O files as the declared link map. */
export function declaredLinkMap(artifact: {
	app: { macho: CapturedMacho[] };
}): DeclaredMacho[] {
	return artifact.app.macho.map((m) => ({
		path: m.path,
		linked: m.linked,
		uuids: m.uuids,
		uuid_must_match: prebuiltPath(m.path),
	}));
}

/** A vendored binary's copy in a root: the digest of its bytes and its UUIDs. */
export interface VendoredCopy {
	sha256: string;
	uuids: { arch: string; uuid: string }[];
}

/**
 * The declared link map of a candidate root, whose vendored binaries follow
 * the pins of the commit it builds (`pins`, from `pinnedVendorDigests`). Each
 * vendored path takes the UUIDs of the root's input copy (`copy`, by path
 * under the vendor folder), only after that copy's digest is proven to be
 * the pin; a missing copy, another digest or a tool the release map lacks is
 * a finding, and the path keeps the release's UUIDs. Every other prebuilt
 * copy, Sparkle among them, keeps the release link map.
 */
export function candidateLinkMap(
	release: DeclaredMacho[],
	pins: [string, string][],
	copy: (path: string) => VendoredCopy | null,
): {
	declared: DeclaredMacho[];
	findings: AuditFinding[];
	/** The copies whose UUIDs now stand for their path, by bundle path. */
	accepted: ({ path: string } & VendoredCopy)[];
} {
	const declared = release.map((d) => ({ ...d }));
	const findings: AuditFinding[] = [];
	const accepted: ({ path: string } & VendoredCopy)[] = [];
	const finding = (where: string, detail: string) =>
		findings.push({ reason: "link-map-uuid", where, detail });
	for (const [path, pin] of pins) {
		const where = `Contents/Resources/bin/${basename(path)}`;
		const entry = declared.find((d) => d.path === where);
		const input = copy(path);
		if (!entry)
			finding(where, `vendored ${path} has no entry in the declared link map`);
		else if (!input)
			finding(where, `the root holds no input copy of vendored ${path}`);
		else if (input.sha256 !== pin)
			finding(
				where,
				`the root's input copy of vendored ${path} has digest ${input.sha256}; the commit pins ${pin}`,
			);
		else {
			entry.uuids = input.uuids;
			accepted.push({ path: where, ...input });
		}
	}
	return { declared, findings, accepted };
}

/** The release's bundle paths as the declared resource list. */
export function declaredResources(jsonl: string): string[] {
	return jsonl
		.split("\n")
		.filter((l) => l.length > 0)
		.map((l) => (JSON.parse(l) as { path: string }).path)
		.sort();
}

/** The engine archive the main executable links, from the link task of the build description. */
export function engineArchive(
	root: string,
	description: string,
): { path: string; sha256: string } | null {
	const manifest = JSON.parse(
		readFileSync(join(root, description, "manifest.json"), "utf8"),
	) as { commands?: Record<string, { args?: string[]; inputs?: string[] }> };
	for (const c of Object.values(manifest.commands ?? {})) {
		const args = c.args ?? [];
		const out = args[args.indexOf("-o") + 1] ?? "";
		if (!out.endsWith("YEN.app/Contents/MacOS/yen")) continue;
		const fileList = args.find((a) => a.endsWith(".LinkFileList"));
		const archives = [
			...args,
			...(fileList && existsSync(fileList)
				? readFileSync(fileList, "utf8").split("\n")
				: []),
		].filter((a) => /\.a$/.test(a) && existsSync(a));
		const lib = archives.find((a) => /YENKit|ghostty|libyen/i.test(a));
		if (lib)
			return {
				path: lib.startsWith(root) ? lib.slice(root.length + 1) : basename(lib),
				sha256: sha256(readFileSync(lib)),
			};
	}
	return null;
}

/** Zig packages a tree fetched, by their package hash folder names. */
export function zigPackages(tree: string): string[] {
	const dir = join(tree, "zig-pkg");
	return existsSync(dir) ? readdirSync(dir).sort() : [];
}

/** The Swift packages pinned in a Package.resolved. */
export function swiftPins(path: string): Row[] {
	const data = JSON.parse(readFileSync(path, "utf8")) as {
		pins?: {
			identity: string;
			location: string;
			state: { revision?: string; version?: string };
		}[];
	};
	return (data.pins ?? []).map((p) => ({
		identity: p.identity,
		location: p.location,
		revision: p.state.revision ?? null,
		version: p.state.version ?? null,
	}));
}
