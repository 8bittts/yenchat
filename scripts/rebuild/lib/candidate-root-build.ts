// The candidate root's build facts (`86-candidate-root.ts`): where the host
// builds inside the root, the deviations from the release pipeline, the bundle
// manifest and archive, and the facts that explain how a rebuilt engine library
// differs from the declared one.

import { spawnSync } from "node:child_process";
import {
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	realpathSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { canonicalJson, sha256 } from "../../lib/rebuild-data";
import {
	fileDigest,
	HOMEBREW_BIN,
	type HostTool,
	hostToolFindings,
	traceCandidates,
} from "./build-root";
import { CANDIDATE_DIR } from "./candidate-root";
import { mustRun, REPO_ROOT } from "./host";
import { versionLine } from "./host-tools-trace";

/** The canonical checkout: the folder that holds the shared git directory. */
export function canonicalCheckout(): string {
	const common = mustRun("git", ["rev-parse", "--git-common-dir"], {
		cwd: REPO_ROOT,
	}).trim();
	return dirname(realpathSync(resolve(REPO_ROOT, common)));
}

export const CANDIDATE_RECORD = `${CANDIDATE_DIR}/root.json`;
/** The 54 work folder inside the root, and the bundle it builds. */
export const HOST_WORK = "host";
export const HOST_BUNDLE = `${HOST_WORK}/dd/Build/Products/ReleaseLocal/YEN.app`;

/** The toolchain the candidate builds on. */
export const CANDIDATE_TOOLCHAIN = {
	zig: "0.17.0",
	xcode_build: "27C47",
	sdk_build: "26C57",
} as const;

/** Throws when the root's Zig, Xcode or SDK build is not the candidate pin. */
export function checkCandidateToolchain(facts: Record<string, string>): void {
	for (const [key, pinned] of Object.entries(CANDIDATE_TOOLCHAIN)) {
		if (facts[key] !== pinned)
			throw new Error(
				`toolchain ${key} is ${facts[key]}; the candidate pins ${pinned}`,
			);
	}
}

/** The candidate's host tools, which `86-candidate-root.ts --trace-tools` pins from a trace build. */
export const CANDIDATE_HOST_TOOLS = `${CANDIDATE_DIR}/host-tools-trace.json`;

/** The host tools the candidate tree at `root` pins; throws when the pin is missing or empty. */
export function pinnedHostTools(root = REPO_ROOT): HostTool[] {
	const path = join(root, CANDIDATE_HOST_TOOLS);
	if (!existsSync(path))
		throw new Error(
			`${CANDIDATE_HOST_TOOLS} is missing; run 86-candidate-root.ts --trace-tools to pin the candidate's host tools`,
		);
	const tools = (
		JSON.parse(readFileSync(path, "utf8")) as { tools?: HostTool[] }
	).tools;
	if (!Array.isArray(tools) || tools.length === 0)
		throw new Error(`${CANDIDATE_HOST_TOOLS}: no host tools pinned`);
	return tools;
}

/** Why `tool` cannot run from `path`, or null when its digest and version are the pinned ones. */
function toolProblem(tool: HostTool, path: string | undefined): string | null {
	if (!path) return "no tool of that name on this Mac";
	if (fileDigest(path) !== tool.sha256) return `${path} has another digest`;
	// A launcher keeps its bytes while the library it loads changes.
	const version = versionLine(path);
	return version === tool.version
		? null
		: `${path} reports "${version}", not "${tool.version}"`;
}

/**
 * The pinned host tools, each at the file that has its pinned digest today:
 * the pinned path, or else the one its name resolves to in Homebrew's folder
 * or the listed system tools, because a Homebrew revision bump moves a tool
 * and keeps its bytes. Throws for a missing or different tool; the pin
 * changes only through 86-candidate-root.ts --trace-tools.
 */
export function candidateHostTools(
	root = REPO_ROOT,
	homebrew = HOMEBREW_BIN,
): HostTool[] {
	const today = traceCandidates(homebrew);
	const problems: string[] = [];
	const tools = pinnedHostTools(root).map((tool) => {
		const [atPin] = hostToolFindings([tool], fileDigest);
		if (!atPin) return tool;
		const path = today.find((c) => c.name === tool.name)?.real;
		const problem = toolProblem(tool, path);
		if (problem || !path) {
			problems.push(`${atPin}; ${problem}`);
			return tool;
		}
		return { ...tool, path };
	});
	if (problems.length > 0) throw new Error(problems.join("; "));
	return tools;
}

/** One line for each tool that no longer runs from its pinned path. */
export function movedHostTools(root: string, tools: HostTool[]): string[] {
	const pinned = new Map(pinnedHostTools(root).map((t) => [t.name, t.path]));
	return tools
		.filter((t) => pinned.get(t.name) !== t.path)
		.map(
			(t) =>
				`${t.name} runs from ${t.path}, pinned at ${pinned.get(t.name)} with the same digest`,
		);
}

export const CANDIDATE_DEVIATIONS = [
	"The mirror comes from the verified engine archive through the extract, agent-file, engine-preparation and version steps of a vendor update, not from 10-update-ghostty.sh, which is a vendor-update script.",
	"The engine library holds the root's paths, so it cannot carry the digest yen-app/engine.json declares; 54-tracked-build.ts --admit-rebuilt-engine admits it when its archive members and symbols equal the declared library's and every other artifact file is equal.",
	"54-tracked-build.ts runs with --disk-margin-gib 3 instead of its 6 GiB default, because the root already holds its engine; its watchdog still stops the build at the 10 GiB floor.",
	"The release record and the Sparkle key are not provided: the host reads public/stable/version.json from the fetched commit and signs ad hoc, and only the engine archive and the vendored tools are inputs besides the commit.",
	"zmx is not built: the host bundles the pinned vendored zmx, as the release does.",
];

/** The deviations of a root without the engine. */
export const LIBRARY_DEVIATIONS = [
	"54-tracked-build.ts runs with --disk-margin-gib 3 instead of its 6 GiB default; its watchdog still stops the build at the 10 GiB floor.",
	"The release record and the Sparkle key are not provided: the host reads public/stable/version.json from the fetched commit and signs ad hoc, and the vendored tools and the pinned downloads are the only inputs besides the commit.",
	"zmx is not built: the host bundles the pinned vendored zmx, as the release does.",
];

/** One bundle path: its type, and the size and digest of a file or the target of a link. */
export interface BundleEntry {
	path: string;
	type: "file" | "dir" | "link";
	size?: number;
	sha256?: string;
	target?: string;
}

/** Every path of a bundle with its type and content digest, sorted by path. */
export function bundleManifest(bundle: string): BundleEntry[] {
	const out: BundleEntry[] = [];
	const visit = (rel: string) => {
		for (const name of readdirSync(join(bundle, rel)).sort()) {
			const path = rel ? `${rel}/${name}` : name;
			const full = join(bundle, path);
			const st = lstatSync(full);
			if (st.isSymbolicLink())
				out.push({ path, type: "link", target: readlinkSync(full) });
			else if (st.isDirectory()) {
				out.push({ path, type: "dir" });
				visit(path);
			} else
				out.push({
					path,
					type: "file",
					size: st.size,
					sha256: sha256(readFileSync(full)),
				});
		}
	};
	visit("");
	if (out.length === 0) throw new Error(`${bundle}: an empty bundle`);
	return out.sort((a, b) => a.path.localeCompare(b.path));
}

/** The one digest over every path of a bundle, which each candidate record names. */
export const bundleDigest = (bundle: string): string =>
	sha256(canonicalJson(bundleManifest(bundle)));

/**
 * Occurrences of each labeled path in a file. A path under /private/tmp or
 * /private/var is counted by its short form, which also matches the long one.
 */
export function pathCounts(
	file: string,
	needles: Record<string, string>,
): Record<string, number> {
	const data = readFileSync(file);
	const out: Record<string, number> = {};
	for (const [label, path] of Object.entries(needles)) {
		const needle = Buffer.from(path.replace(/^\/private(?=\/(tmp|var)\/)/, ""));
		let n = 0;
		for (
			let at = data.indexOf(needle);
			at >= 0;
			at = data.indexOf(needle, at + 1)
		)
			n++;
		out[label] = n;
	}
	return out;
}

/** Per archive member (by position), the size of each section `size -m` lists. */
export function memberSections(
	sizeText: string,
): Map<string, Map<string, number>> {
	const out = new Map<string, Map<string, number>>();
	let current: Map<string, number> | null = null;
	for (const line of sizeText.split("\n")) {
		const member = /\(([^()]+)\):$/.exec(line);
		if (member?.[1]) {
			current = new Map();
			out.set(`${out.size}:${member[1]}`, current);
			continue;
		}
		const section = /^\s+Section \((\w+), (\w+)\): (\d+)$/.exec(line);
		if (section && current)
			current.set(`${section[1]},${section[2]}`, Number(section[3]));
	}
	return out;
}

/** The sections whose size differs in at least one member, with how many members differ. */
export function sectionSizeDifferences(
	a: Map<string, Map<string, number>>,
	b: Map<string, Map<string, number>>,
): { members_only_one_side: number; sections: Record<string, number> } {
	const sections: Record<string, number> = {};
	let oneSide = 0;
	for (const key of new Set([...a.keys(), ...b.keys()])) {
		const x = a.get(key);
		const y = b.get(key);
		if (!x || !y) {
			oneSide++;
			continue;
		}
		for (const name of new Set([...x.keys(), ...y.keys()]))
			if (x.get(name) !== y.get(name))
				sections[name] = (sections[name] ?? 0) + 1;
	}
	return {
		members_only_one_side: oneSide,
		sections: Object.fromEntries(
			Object.entries(sections).sort(([p], [q]) => p.localeCompare(q)),
		),
	};
}

function sizeOf(lib: string): Map<string, Map<string, number>> {
	const r = spawnSync("/usr/bin/size", ["-m", lib], {
		encoding: "utf8",
		maxBuffer: 256 * 1024 * 1024,
	});
	if (r.status !== 0) throw new Error(`size -m exited ${r.status}`);
	const sections = memberSections(r.stdout ?? "");
	if (sections.size === 0)
		throw new Error(`size -m listed no member of ${lib}`);
	return sections;
}

/** How the section sizes of two static libraries differ, member by member. */
export function sectionDifferences(
	declared: string,
	rebuilt: string,
): ReturnType<typeof sectionSizeDifferences> & { members: number } {
	const a = sizeOf(declared);
	return { ...sectionSizeDifferences(a, sizeOf(rebuilt)), members: a.size };
}

const TAR_ENV = {
	COPYFILE_DISABLE: "1",
	NODE_ENV: "production" as const,
	PATH: "/usr/bin:/bin",
};

/** Write a tar of `names` in `folder`, without the metadata a tar on macOS adds. */
export function packTar(tar: string, folder: string, names: string[]): void {
	mustRun(
		"/usr/bin/tar",
		["--no-mac-metadata", "--no-xattrs", "-cf", tar, "-C", folder, ...names],
		{ env: TAR_ENV },
	);
}

/** Unpack an archive that holds `YEN.app` alone into a new folder, with its file modes. */
export function unpackApp(tar: string, dir: string): string {
	mkdirSync(dir, { recursive: true });
	if (readdirSync(dir).length > 0) throw new Error(`${dir} is not empty`);
	mustRun("/usr/bin/tar", ["--no-mac-metadata", "-xpf", tar, "-C", dir], {
		env: TAR_ENV,
	});
	if (readdirSync(dir).join() !== "YEN.app")
		throw new Error("the archive holds more than YEN.app");
	return join(dir, "YEN.app");
}
