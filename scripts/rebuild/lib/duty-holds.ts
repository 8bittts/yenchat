// The check that makes the version-and-identity class of the two-pipeline
// statement hold (`_docs/16-rebuild.md` → Build responsibilities → Two
// pipelines). The reference pipeline writes the version.json version and
// build number into the generated project (02-sync-versions.sh) and both
// pipelines run the same bundle driver, which stamps the version, build and
// commit into the app's Info.plist. The tracked host's own project settings
// must equal what 02-sync-versions.sh writes, and the host's bundle phase
// must read version.json and .git at the paths the reference driver reads.

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { git } from "./host";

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
