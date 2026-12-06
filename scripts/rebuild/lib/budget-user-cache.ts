// The shared per-user tool caches a cold build run does not reset, and the
// rule that turns a compiled cache found there into inconclusive cold rows.
// Written by scripts/rebuild/84-budget-user-cache.ts, read by the record.

export const USER_CACHE_PATH = "rebuild/budget-runs/build-user-cache.json";

/** Top-level folders of developer tools whose names may be recorded; any other folder is only counted. */
export const TOOL_FOLDER =
	/^(com\.apple\.(DeveloperTools|dt\.[\w.-]+|xcodebuild|ibtool[\w.-]*|actool|swift[\w.-]*)|org\.llvm\.clang[\w.-]*|org\.swift\.[\w.-]+|clang|swift[\w.-]*)$/;

/** A compiled module, precompiled header or object file: the caches a cold run must not find warm. */
export const COMPILED_FILE = /\.(pcm|pch|o|swiftmodule)$/;

/** The rows whose workload is a cold build; a compiled cache in the shared folder makes them inconclusive. */
export const COLD_KEYS = [
	"build-cold-app",
	"build-cold-zmx",
	"build-cold-tools",
	"build-cold-total",
	"bump-engine-steps",
	"bump-total",
] as const;

/**
 * What a cold run makes fresh and what stays shared and warm. The budget
 * record carries this text, so the definition is data beside the numbers.
 */
export const COLD_DEFINITION = {
	fresh: [
		"the engine tree, rebuilt from the verified archive",
		"Zig local and global caches",
		"Xcode DerivedData with its module cache, under the clone's own HOME",
		"zmx local and global caches",
	],
	shared_warm: [
		"Xcode's per-user plug-in caches (PlugInCache-*.xcplugincache) in the per-user cache folder",
		"Xcode's SDK stat cache (SDKStatCaches.noindex) in the per-user cache folder",
		"clang's module-validation session file (org.llvm.clang/ModuleCache.noindex/Session.modulevalidation), which holds no compiled module",
		"the file-system cache of the operating system and the installed Xcode and Zig toolchains",
	],
	comparison:
		"This shared state is equal for the reference and the candidate only when both run in one session on the same host, alternating, which the comparison rule requires.",
} as const;

export interface UserCacheFolder {
	name: string;
	files: number;
	bytes: number;
}

export interface UserCacheRecord {
	family: "build";
	evidence: "executed";
	harness: { script: string; sha256: string };
	folder: string;
	window: { since: string; until: string };
	unreadable_entries: number;
	tool_folders: UserCacheFolder[];
	other: { folders: number; files: number; bytes: number };
	compiled: { files: number; folders: string[] };
}

/** Group changed files by top-level folder; name only developer-tool folders. */
export function userCacheSummary(
	files: { top: string; name: string; bytes: number }[],
): Pick<UserCacheRecord, "tool_folders" | "other" | "compiled"> {
	const tools = new Map<string, UserCacheFolder>();
	const others = new Set<string>();
	let otherFiles = 0;
	let otherBytes = 0;
	const compiledIn = new Set<string>();
	let compiled = 0;
	for (const f of files) {
		if (COMPILED_FILE.test(f.name)) {
			compiled++;
			compiledIn.add(TOOL_FOLDER.test(f.top) ? f.top : "other");
		}
		if (TOOL_FOLDER.test(f.top)) {
			const t = tools.get(f.top) ?? { name: f.top, files: 0, bytes: 0 };
			t.files++;
			t.bytes += f.bytes;
			tools.set(f.top, t);
		} else {
			others.add(f.top);
			otherFiles++;
			otherBytes += f.bytes;
		}
	}
	return {
		tool_folders: [...tools.values()].sort((a, b) =>
			a.name.localeCompare(b.name),
		),
		other: { folders: others.size, files: otherFiles, bytes: otherBytes },
		compiled: { files: compiled, folders: [...compiledIn].sort() },
	};
}

/** Why a cold row is inconclusive because of the shared cache, or null. */
export function userCacheReason(
	key: string,
	record: UserCacheRecord | null,
): string | null {
	if (!(COLD_KEYS as readonly string[]).includes(key)) return null;
	if (!record)
		return "no scan of the per-user cache folder for this build family";
	if (record.compiled.files === 0) return null;
	return `${record.compiled.files} compiled-module or object files changed in the per-user cache folder (${record.compiled.folders.join(", ")}) during the family, so a cold run may have found them warm`;
}
