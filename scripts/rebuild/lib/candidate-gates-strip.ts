// What a release does to the candidate's executables before it signs them
// (`_docs/16-rebuild.md` → Candidate root → Candidate gates).
//
// `08-candidate-gates.ts` runs the release's own `strip_build_paths` on its
// scratch copy, so the gates judge the files a release would ship. The facts
// before and after are read here, not by the shell code that strips.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, sha256 } from "../../lib/rebuild-data";
import { regionOf } from "./candidate-gates-controls";
import { type GateRun, sandboxed } from "./candidate-gates-run";
import { bundleManifest } from "./candidate-root-build";

export const STRIP_LIBRARY = "scripts/lib/build-paths.sh";

export interface ExecutableFacts {
	sha256: string;
	uuid: string;
	/** Names of its own in the symbol table that macOS does not need to load the file. */
	spare_names: number;
	/** Absolute paths in the symbol table. */
	paths: number;
}

export interface StrippedFile {
	path: string;
	before: ExecutableFacts;
	after: ExecutableFacts;
}

export interface StripRecord {
	files: StrippedFile[];
	/** Every bundle path whose entry differs after the strip. */
	changed: string[];
	/** The fingerprint scan on the candidate as it was built. */
	as_built: GateRun;
}

/** The bundle paths of the library's strip list. */
export function stripList(root: string): string[] {
	const path = join(root, STRIP_LIBRARY);
	if (!existsSync(path)) return [];
	const list = /^STRIPPED_EXECUTABLES=\(\n([\s\S]*?)^\)/m.exec(
		readFileSync(path, "utf8"),
	);
	return [...(list?.[1] ?? "").matchAll(/^ {4}"([^"|]+)\|[^"]+"$/gm)].map(
		(m) => m[1] as string,
	);
}

function tool(cmd: string, args: string[]): string {
	const r = spawnSync(cmd, args, {
		encoding: "utf8",
		maxBuffer: 256 * 1024 * 1024,
	});
	if (r.status !== 0) throw new Error(`${cmd}: ${r.stderr}`);
	return r.stdout;
}

export function executableFacts(path: string): ExecutableFacts {
	const data = readFileSync(path);
	const { offset, size } = regionOf(data, "symbols");
	const names = data.toString("latin1", offset, offset + size).split("\0");
	const uuids = [
		...tool("/usr/bin/dwarfdump", ["--uuid", path]).matchAll(/^UUID: (\S+)/gm),
	];
	return {
		sha256: sha256(data),
		uuid: uuids.map((m) => m[1]).join(),
		spare_names: (
			tool("/usr/bin/nm", ["-mU", path]).match(
				/^\S+ \([^)]*\) (?!weak |\[referenced dynamically\] )/gm,
			) ?? []
		).length,
		paths: names.filter((n) => n.startsWith("/")).length,
	};
}

/** The paths whose entries differ between two folder manifests. */
export function changedPaths(
	before: ReturnType<typeof bundleManifest>,
	after: ReturnType<typeof bundleManifest>,
): string[] {
	const entries = (m: ReturnType<typeof bundleManifest>) =>
		new Map(m.map((e) => [e.path, canonicalJson(e)]));
	const [a, b] = [entries(before), entries(after)];
	return [...new Set([...a.keys(), ...b.keys()])]
		.filter((p) => a.get(p) !== b.get(p))
		.sort();
}

/** Strip `app`, a copy inside `scratch`, with the release's own function. */
export function stripCopy(
	root: string,
	scratch: string,
	app: string,
): Omit<StripRecord, "as_built"> {
	const list = stripList(root);
	const facts = () => list.map((p) => executableFacts(join(app, p)));
	const before = { facts: facts(), manifest: bundleManifest(app) };
	const run = sandboxed(scratch, [
		"/bin/bash",
		"-c",
		'set -euo pipefail; source "$1"; strip_build_paths "$2" "$3"',
		"strip",
		join(root, STRIP_LIBRARY),
		app,
		root,
	]);
	if (
		run.status !== 0 ||
		!run.out.includes(`RAN|strip-build-paths|files=${list.length}\n`)
	)
		throw new Error(`the strip failed: ${run.out}`);
	const after = facts();
	return {
		files: list.map((path, i) => ({
			path,
			before: before.facts[i] as ExecutableFacts,
			after: after[i] as ExecutableFacts,
		})),
		changed: changedPaths(before.manifest, bundleManifest(app)),
	};
}

function fileFindings({ path, before, after }: StrippedFile): string[] {
	const out: string[] = [];
	if (before.paths === 0) out.push(`${path}: the strip had no path to remove`);
	if (after.paths !== 0) out.push(`${path}: a path is left after the strip`);
	if (before.uuid === "" || after.uuid !== before.uuid)
		out.push(`${path}: the strip did not keep the UUID`);
	if (before.spare_names === 0)
		out.push(`${path}: the strip had no name to remove`);
	if (after.spare_names !== 0)
		out.push(`${path}: a name is left after the strip`);
	return out;
}

/** Every reason the record does not show the release's strip. */
export function stripFindings(
	record: StripRecord | undefined,
	root: string,
): string[] {
	if (!record)
		return ["the record is of a candidate that was not stripped; run again"];
	const list = stripList(root).sort();
	if (list.length === 0) return [`${STRIP_LIBRARY} names no file to strip`];
	const same = (paths: string[]) =>
		canonicalJson([...paths].sort()) === canonicalJson(list);
	const out = record.files.flatMap(fileFindings);
	if (!same(record.files.map((f) => f.path)))
		out.push("the stripped files are not the release's list");
	if (!same(record.changed))
		out.push("the strip changed other files than the release's list");
	for (const path of list)
		if (
			record.as_built.passed ||
			!record.as_built.issues.some((i) =>
				i.startsWith(`build-path:symbol_table|app:${path}|`),
			)
		)
			out.push(`the scan did not refuse ${path} as it was built`);
	return out;
}
