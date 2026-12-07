// The repository's pins of the rollback archive, read from the committed
// records, and the committed manifest (`_docs/16-rebuild.md` → Rollback archive).

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DECLARED_INPUTS, type DeclaredInputs } from "./build-root";
import { REPO_ROOT } from "./host";
import {
	ARCHIVE_RECORD,
	type ArchiveManifest,
	type ArchivePins,
} from "./rollback-archive";

/**
 * The Swift package of the app. rebuild/reference.json pins its revision; the
 * checksum is the one Package.swift declares at that revision, which the
 * collector and SwiftPM both check.
 */
export const SPARKLE = {
	repository: "https://github.com/sparkle-project/Sparkle",
	version: "2.9.6",
	artifact:
		"https://github.com/sparkle-project/Sparkle/releases/download/2.9.6/Sparkle-for-Swift-Package-Manager.zip",
	checksum: "8d5fb41d960b43f4a68aa14126bf62b098544ec8d191cdcc73eb14e63a8e7606",
} as const;

export interface ReferenceFacts {
	engine: {
		dependencies: { name: string; hash: string | null; url: string | null }[];
		source_archive_url: string;
	};
	machine: { macos: { build: string; version: string } };
	release: { sha256: string; url: string; version: string };
	sparkle: { bundled_version: string; revision: string };
	toolchain: {
		bun: string;
		sdk: { build: string; version: string };
		xcode: { build: string; version: string };
	};
	vendors: { zmx: { source_archive_url: string } };
}

interface AuditFacts {
	dependency_map: {
		zig_packages_engine: string[];
		zig_packages_zmx: string[];
	};
}

function readJson<T>(root: string, path: string): T {
	return JSON.parse(readFileSync(join(root, path), "utf8")) as T;
}

export function referenceFacts(root: string = REPO_ROOT): ReferenceFacts {
	return readJson<ReferenceFacts>(root, "rebuild/reference.json");
}

/** The Zig packages the audited networked root unpacked for the engine and for zmx. */
export function auditedPackages(root: string = REPO_ROOT): {
	engine: string[];
	zmx: string[];
} {
	const audit = readJson<AuditFacts>(root, "rebuild/build/audit-a.json");
	const { zig_packages_engine, zig_packages_zmx } = audit.dependency_map;
	return {
		engine: [...zig_packages_engine].sort(),
		zmx: [...zig_packages_zmx].sort(),
	};
}

export function archivePins(root: string = REPO_ROOT): ArchivePins {
	const ref = referenceFacts(root);
	if (ref.sparkle.bundled_version !== SPARKLE.version)
		throw new Error("rebuild/reference.json pins another Sparkle version");
	const { engine, zmx } = auditedPackages(root);
	const build = (t: { build: string; version: string }) =>
		`${t.version} (${t.build})`;
	return {
		declared: readJson<DeclaredInputs>(root, DECLARED_INPUTS),
		release: ref.release,
		sparkle: {
			revision: ref.sparkle.revision,
			version: SPARKLE.version,
			checksum: SPARKLE.checksum,
		},
		zigPackages: [...new Set([...engine, ...zmx])].sort(),
		toolchain: {
			macos: build(ref.machine.macos),
			xcode: build(ref.toolchain.xcode),
			sdk: build(ref.toolchain.sdk),
			bun: ref.toolchain.bun,
		},
	};
}

/** The URL of one small pinned Zig package, which the fetch controls ask for. */
export function probeUrl(ref: ReferenceFacts): string {
	const url = ref.engine.dependencies.find((d) => d.name === "zig_js")?.url;
	if (!url) throw new Error("rebuild/reference.json pins no URL for zig_js");
	return url;
}

export function committedManifest(root: string = REPO_ROOT): {
	manifest: ArchiveManifest;
	text: string;
} {
	const text = readFileSync(join(root, ARCHIVE_RECORD), "utf8");
	return { manifest: JSON.parse(text) as ArchiveManifest, text };
}
