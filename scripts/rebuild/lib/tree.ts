// File-tree digests and checked output for the inventory generators.

import {
	lstatSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
	machinePrivacyContext,
	privacyFindings,
	sha256,
} from "../../lib/rebuild-data";
import { REPO_ROOT } from "./host";

/** `path -> sha256` (or `link:<target>` for a symlink) for every file under `root`. */
export function treeDigests(
	root: string,
	skip: (rel: string) => boolean = () => false,
): Map<string, string> {
	const out = new Map<string, string>();
	const visit = (dir: string) => {
		for (const name of readdirSync(join(root, dir)).sort()) {
			const rel = dir ? `${dir}/${name}` : name;
			if (skip(rel)) continue;
			const path = join(root, rel);
			const stat = lstatSync(path);
			if (stat.isSymbolicLink()) out.set(rel, `link:${readlinkSync(path)}`);
			else if (stat.isDirectory()) visit(rel);
			else out.set(rel, sha256(readFileSync(path)));
		}
	};
	visit("");
	return out;
}

/** Build outputs inside the generated tree; everything else must match the replay. */
export const BUILD_OUTPUTS = [
	".yen-zig-global-cache",
	".zig-cache",
	"macos/YENKit.xcframework",
	"macos/build",
	"zig-out",
	"zig-pkg",
];

export function isBuildOutput(rel: string): boolean {
	return BUILD_OUTPUTS.some(
		(root) => rel === root || rel.startsWith(`${root}/`),
	);
}

/** One digest for a whole tree: SHA-256 of its sorted `path<TAB>digest` lines. */
export function listingSha256(digests: Map<string, string>): string {
	const lines = [...digests]
		.sort(([a], [b]) => (a < b ? -1 : 1))
		.map(([path, sha]) => `${path}\t${sha}\n`);
	return sha256(lines.join(""));
}

/** A stable row ID: the set prefix and the first 12 hex digits of the key's SHA-256. */
export function rowId(prefix: string, key: string): string {
	return `${prefix}-${sha256(key).slice(0, 12)}`;
}

/** Fail before writing when the output holds a home path, a machine name or an email address. */
export function writeChecked(path: string, text: string): void {
	const findings = privacyFindings(text, path, machinePrivacyContext());
	if (findings.length > 0) {
		const rejected = process.env.YEN_REBUILD_REJECTED;
		if (rejected) writeFileSync(rejected, text);
		throw new Error(
			`${path}: ${findings.map((f) => f.problem).join(", ")} (set YEN_REBUILD_REJECTED=<scratch file> to keep the rejected text)`,
		);
	}
	writeFileSync(join(REPO_ROOT, path), text);
}

export function extensionKind(path: string): string {
	const name = path.slice(path.lastIndexOf("/") + 1);
	const dot = name.lastIndexOf(".");
	return dot > 0 ? name.slice(dot + 1).toLowerCase() : "none";
}
