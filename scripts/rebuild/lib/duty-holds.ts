// The checks that make two input classes of the two-pipeline statement hold
// (`_docs/16-rebuild.md` → Build responsibilities → Two pipelines).
//
// Patched files: the reference pipeline patches the mirror at build time
// with the overlay pipeline; the tracked host compiles patched copies under
// yen-app/inherited. The patch lock records the digest of every pipeline
// input and of every patched copy, and is written only when each copy equals
// the file the pipeline generated. A change to an input without the copies,
// or to a copy without an input, fails until the lock is written again from
// a generated tree that agrees. The lock cannot tell a tree that predates an
// input change, so the tree is generated again before the lock is written.
//
// Version and identity: the reference pipeline writes the version.json
// version and build number into the generated project (02-sync-versions.sh)
// and both pipelines run the same bundle driver, which stamps the version,
// build and commit into the app's Info.plist. The tracked host's own
// project settings stamp every other plist (the Dock plug-in's), so each
// must equal what 02-sync-versions.sh writes, and the host's bundle phase
// must read version.json and .git at the paths the reference driver reads.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, sha256 } from "../../lib/rebuild-data";
import { git } from "./host";

export const PATCH_LOCK = "rebuild/duties/patch-lock.json";
const DRIVER = "yen-terminal/apply-overlays.sh";
const PIPELINE_DIRS = [
	"scripts/lib/overlay-phases/",
	"scripts/lib/overlay-data/",
	"scripts/lib/patches/",
	"yen-terminal/customizations/icons/",
];
const PINS = ["yen-terminal/.ghostty-baseline", "yen-terminal/VENDOR_INFO.txt"];
const HOST_ROWS = "rebuild/rows/tracked-host.jsonl";
const LIB_REF = /scripts\/lib\/[A-Za-z0-9_.-]+\.(?:sh|py|txt|tsv|sed)\b/g;

export interface RepoFiles {
	root: string;
	files: Set<string>;
	bytes(path: string): Buffer | null;
}

export function repoFiles(root: string): RepoFiles {
	const files = new Set(git(["ls-files"], root).split("\n").filter(Boolean));
	return {
		root,
		files,
		bytes: (p) => (files.has(p) ? readFileSync(join(root, p)) : null),
	};
}

/**
 * The patch pipeline's inputs: its driver, every file in the phase, data,
 * patch and icon folders, the engine pin, and each `scripts/lib` file any of
 * those names, followed through the files it adds. A named file that is not
 * tracked is a finding.
 */
export function patchInputs(rf: RepoFiles): {
	paths: string[];
	findings: string[];
} {
	const findings: string[] = [];
	const set = new Set<string>([DRIVER, ...PINS]);
	for (const f of rf.files)
		if (PIPELINE_DIRS.some((d) => f.startsWith(d))) set.add(f);
	const queue = [...set];
	while (queue.length > 0)
		for (const ref of libRefs(rf, queue.pop() as string)) {
			if (set.has(ref)) continue;
			set.add(ref);
			if (rf.files.has(ref)) queue.push(ref);
		}
	for (const p of set)
		if (!rf.files.has(p))
			findings.push(
				`patched-file|input|${p} is named by the pipeline but not tracked`,
			);
	return { paths: [...set].filter((p) => rf.files.has(p)).sort(), findings };
}

/** The `scripts/lib` files a shell or Python file names. */
function libRefs(rf: RepoFiles, file: string): string[] {
	if (!/\.(?:sh|py)$/.test(file)) return [];
	const text = rf.bytes(file)?.toString("utf8") ?? "";
	return [...text.matchAll(LIB_REF)].map((m) => m[0]);
}

export interface PatchedCopy {
	path: string;
	host: string;
}

/** The tracked host's patched copies, from its committed plan rows. */
export function patchedCopies(rf: RepoFiles): PatchedCopy[] {
	const text = rf.bytes(HOST_ROWS)?.toString("utf8") ?? "";
	return text
		.split("\n")
		.filter(Boolean)
		.map((l) => JSON.parse(l) as Record<string, unknown>)
		.filter((r) => r.class === "inherited-patched")
		.map((r) => ({ path: String(r.path), host: String(r.host) }))
		.sort((a, b) => a.path.localeCompare(b.path));
}

function digest(rf: RepoFiles, path: string): string | null {
	const b = rf.bytes(path);
	return b === null ? null : sha256(b);
}

/** The lock as the repository stands now. */
export function lockBody(rf: RepoFiles): {
	body: Record<string, unknown>;
	findings: string[];
} {
	const { paths, findings } = patchInputs(rf);
	const copies = patchedCopies(rf).map((c) => ({
		...c,
		sha256: digest(rf, c.host),
	}));
	for (const c of copies)
		if (c.sha256 === null)
			findings.push(`patched-file|copy|${c.host} is not tracked`);
	if (paths.length === 0) findings.push("patched-file|input|no pipeline input");
	if (copies.length === 0) findings.push("patched-file|copy|no patched copy");
	const inputs = paths.map((path) => ({ path, sha256: digest(rf, path) }));
	return {
		body: {
			copies,
			evidence: "executed",
			inputs,
			reads:
				"Each patched copy under yen-app/inherited, and each input of the patch pipeline that generates the reference's copy at build time.",
			written_when:
				"bun scripts/rebuild/48-two-pipelines.ts --lock, with the generated tree, after every copy equals the generated file. The tree must be generated from the inputs as they stand: the script compares the copies with the tree and cannot tell a tree that predates an input change.",
		},
		findings,
	};
}

type Entry = { path: string; sha256: string | null };

function changed(now: Entry[], was: Entry[]): string[] {
	const old = new Map(was.map((e) => [e.path, e.sha256]));
	const cur = new Map(now.map((e) => [e.path, e.sha256]));
	const out: string[] = [];
	for (const [p, d] of cur) if (old.get(p) !== d) out.push(p);
	for (const p of old.keys()) if (!cur.has(p)) out.push(p);
	return out.sort();
}

/** Findings when the committed lock no longer matches the inputs and copies. */
export function patchedFindings(rf: RepoFiles): string[] {
	const { body, findings } = lockBody(rf);
	const lockPath = join(rf.root, PATCH_LOCK);
	const raw = existsSync(lockPath) ? readFileSync(lockPath) : null;
	if (raw === null)
		return [...findings, `patched-file|lock|${PATCH_LOCK} is missing`];
	const lock = JSON.parse(raw.toString("utf8")) as Record<string, Entry[]>;
	const inputs = changed(body.inputs as Entry[], lock.inputs ?? []);
	const copies = changed(body.copies as Entry[], lock.copies ?? []);
	const relock =
		"generate the tree again, then write the copies with 53-tracked-host.ts --write and the lock with 48-two-pipelines.ts --lock";
	if (inputs.length > 0)
		findings.push(
			`patched-file|lock|${inputs.length} patch pipeline input(s) changed since the copies were locked (${inputs.slice(0, 3).join(", ")}); ${relock}`,
		);
	if (copies.length > 0)
		findings.push(
			`patched-file|lock|${copies.length} patched copy(ies) changed since the lock (${copies.slice(0, 3).join(", ")}); ${relock}`,
		);
	if (findings.length === 0 && raw.toString("utf8") !== lockText(body))
		findings.push(
			`patched-file|lock|${PATCH_LOCK} is not the text --lock writes; write it again with 48-two-pipelines.ts --lock`,
		);
	return findings;
}

/** For `--lock`: each patched copy must equal the file the pipeline generated. */
export function treeFindings(rf: RepoFiles, tree: string): string[] {
	if (!existsSync(tree)) return [`patched-file|tree|${tree} is missing`];
	return patchedCopies(rf).flatMap((c) => {
		const gen = join(tree, c.path);
		if (!existsSync(gen))
			return [`patched-file|tree|${c.path} is absent from the generated tree`];
		const host = rf.bytes(c.host);
		return host?.equals(readFileSync(gen))
			? []
			: [`patched-file|tree|${c.host} differs from the generated ${c.path}`];
	});
}

export function lockText(body: Record<string, unknown>): string {
	return canonicalJson(body);
}

// Version and identity.

const VERSION_JSON = "public/stable/version.json";
const HOST_PROJECT = "yen-app/YEN.xcodeproj/project.pbxproj";
const HOST_PLIST = "yen-app/inherited/macos/YEN-Info.plist";

/** The version and build number 02-sync-versions.sh writes, from the repository's version-utils.sh. */
export function referenceVersion(
	utils: string,
	versionJson: string,
): { version: string; build: string } | null {
	const res = spawnSync(
		"bash",
		[
			"-c",
			'source "$1" && v=$(get_version "$2") && n=$(get_version_int "$v") && printf "%s %s\\n" "$v" "$n"',
			"_",
			utils,
			versionJson,
		],
		{
			encoding: "utf8",
			env: { PATH: "/usr/bin:/bin", NODE_ENV: "production" },
		},
	);
	const m = /^(\S+) (\d+)$/.exec(res.stdout.trim());
	return res.status === 0 && m
		? { version: m[1] as string, build: m[2] as string }
		: null;
}

const SETTINGS: [RegExp, "build" | "version", string][] = [
	[/MARKETING_VERSION = "?([^";]*)"?;/g, "version", "MARKETING_VERSION"],
	[
		/CURRENT_PROJECT_VERSION = "?([^";]*)"?;/g,
		"build",
		"CURRENT_PROJECT_VERSION",
	],
	[
		/INFOPLIST_KEY_CFBundleShortVersionString = "?([^";]*)"?;/g,
		"version",
		"INFOPLIST_KEY_CFBundleShortVersionString",
	],
	[
		/INFOPLIST_KEY_CFBundleVersion = "?([^";]*)"?;/g,
		"build",
		"INFOPLIST_KEY_CFBundleVersion",
	],
];

type Ref = { version: string; build: string };

/** Each version setting of the host project that differs from the reference's value. */
function settingFindings(
	project: string,
	ref: Ref | null,
): { findings: string[]; compared: number } {
	const findings: string[] = [];
	let compared = 0;
	for (const [re, kind, name] of SETTINGS)
		for (const [, value] of project.matchAll(re)) {
			compared += 1;
			if (ref && value !== ref[kind])
				findings.push(
					`version-and-identity|host|${name} = ${value} in ${HOST_PROJECT}; 02-sync-versions.sh writes ${ref[kind]}`,
				);
		}
	if (compared === 0)
		findings.push(
			`version-and-identity|host|no version setting in ${HOST_PROJECT}`,
		);
	return { findings, compared };
}

/** A literal version in the host plist would override the build settings. */
function plistFindings(plist: string): string[] {
	return ["CFBundleShortVersionString", "CFBundleVersion"].flatMap((key) => {
		const m = new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`).exec(
			plist,
		);
		return m && !(m[1] as string).startsWith("$(")
			? [
					`version-and-identity|host|${HOST_PLIST} holds ${key} ${m[1]}; the build settings must supply it`,
				]
			: [];
	});
}

/** The bundle phase must link version.json and .git at the paths the reference driver reads. */
function viewFindings(project: string): string[] {
	return [`'${VERSION_JSON}=${VERSION_JSON}'`, "'.git=.git'"].flatMap((view) =>
		project.includes(view)
			? []
			: [
					`version-and-identity|host|the bundle phase does not map ${view}, so the driver would not read the reference's version.json or commit`,
				],
	);
}

/** Findings when the host would stamp another version, build or commit than the reference for this commit. */
export function versionFindings(rf: RepoFiles): {
	findings: string[];
	receipt: Record<string, unknown>;
} {
	const ref = referenceVersion(
		join(rf.root, "scripts/lib/version-utils.sh"),
		join(rf.root, VERSION_JSON),
	);
	const project = rf.bytes(HOST_PROJECT)?.toString("utf8") ?? "";
	const plist = rf.bytes(HOST_PLIST)?.toString("utf8") ?? "";
	const settings = settingFindings(project, ref);
	const findings = [
		...(ref
			? []
			: [
					`version-and-identity|reference|cannot read the version from ${VERSION_JSON}`,
				]),
		...settings.findings,
		...plistFindings(plist),
		...viewFindings(project),
	];
	return { findings, receipt: { host_settings_compared: settings.compared } };
}
