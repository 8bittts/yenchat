// The dependency map and the link map of a built root (`_docs/16-rebuild.md` →
// Clean-root builds and maps), read from the root's own files and from the
// Mach-O tools.

import {
	closeSync,
	existsSync,
	lstatSync,
	openSync,
	readdirSync,
	readFileSync,
	readSync,
} from "node:fs";
import { basename, join } from "node:path";
import { type Row, sha256 } from "../../lib/rebuild-data";
import type { AuditFinding, MachoFacts } from "./build-audit";
import { mustRun } from "./host";

/** Thin and universal files of 32 and 64 bits in both byte orders, as `scripts/release/macho-code.py` lists them. */
const MACHO_MAGIC = new Set([
	0xfeedface, 0xcefaedfe, 0xfeedfacf, 0xcffaedfe, 0xcafebabe, 0xbebafeca,
	0xcafebabf, 0xbfbafeca,
]);

function isMachO(path: string): boolean {
	if (!lstatSync(path).isFile()) return false;
	const head = Buffer.alloc(4);
	const fd = openSync(path, "r");
	try {
		return (
			readSync(fd, head, 0, 4, 0) === 4 && MACHO_MAGIC.has(head.readUInt32BE(0))
		);
	} finally {
		closeSync(fd);
	}
}

/** Files of a folder (not symlinks) that start with a Mach-O magic number; a file that cannot be read throws. */
export function machoFiles(root: string, paths: string[]): string[] {
	return paths.filter((p) => isMachO(join(root, p)));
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

/** A vendored binary's copy in a root: the digest of its bytes and its UUIDs. */
export interface VendoredCopy {
	sha256: string;
	uuids: { arch: string; uuid: string }[];
}

/**
 * The bundle's vendored binaries against the root's input copies (`copy`, by
 * path under the vendor folder): each copy's digest must be the pin of the
 * commit the root built (`pins`, from `commitVendorPins`), and the bundled
 * file must have exactly the copy's (architecture, UUID) pairs, because the
 * release signs it again and its digest is another one.
 */
export function vendoredCopies(
	machos: MachoFacts[],
	pins: [string, string][],
	copy: (path: string) => VendoredCopy | null,
): {
	findings: AuditFinding[];
	/** The copies whose digest is the pin, by bundle path. */
	accepted: ({ path: string } & VendoredCopy)[];
} {
	const findings: AuditFinding[] = [];
	const accepted: ({ path: string } & VendoredCopy)[] = [];
	const pairs = (u: VendoredCopy["uuids"]) =>
		u
			.map((x) => `${x.arch} ${x.uuid}`)
			.sort()
			.join(", ");
	const machoAt = new Map(machos.map((m) => [m.path, m]));
	for (const [path, pin] of pins) {
		const where = `Contents/Resources/bin/${basename(path)}`;
		const finding = (detail: string) =>
			findings.push({ reason: "link-map-uuid", where, detail });
		const built = machoAt.get(where);
		const input = copy(path);
		if (!input) finding(`the root holds no input copy of vendored ${path}`);
		else if (input.sha256 !== pin)
			finding(
				`the root's input copy of vendored ${path} has digest ${input.sha256}; the commit pins ${pin}`,
			);
		else {
			accepted.push({ path: where, ...input });
			if (!built) finding(`the bundle lacks vendored ${path}`);
			else if (
				built.uuids.length === 0 ||
				pairs(built.uuids) !== pairs(input.uuids)
			)
				finding(
					`the bundled file has UUIDs ${pairs(built.uuids) || "none"}, its pinned copy ${pairs(input.uuids) || "none"}`,
				);
		}
	}
	return { findings, accepted };
}

/** The engine archive the main executable links (the one whose path matches `name`), from the link task of the build description. */
export function engineArchive(
	root: string,
	description: string,
	name = /YENKit|ghostty|libyen/i,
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
		const lib = archives.find((a) => name.test(a));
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
