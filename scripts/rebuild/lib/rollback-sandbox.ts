// The profile the rollback rebuild runs under (`_docs/16-rebuild.md` →
// Rollback archive) and the judgment of the controls that prove it: no process
// of the build has the network, and none can read the operator's home, the
// checkouts or another scratch folder, so only the archive can supply an input.
//
// A child inherits the profile and cannot leave it. A service that launchd
// starts is no child, so the profile also refuses the lookup of the services
// that could fetch for the build.

/** Services outside the build's process tree that could reach the network for it. */
export const BLOCKED_SERVICES = {
	names: ["com.apple.nsurlsessiond"],
	prefixes: ["com.apple.dt.Xcode.sourcecontrol."],
} as const;

export interface SandboxPaths {
	/** Folders no process of the build may read or write. */
	hidden: string[];
	/** Folders and files inside them that stay readable: the archive, the builder and bun. */
	readable: string[];
	/** Folders of which only the list of names is readable: bun resolves the checkout's own path. */
	listable: string[];
	/** The work folder: the only place under a hidden folder the build may write. */
	work: string;
}

/** A path as a profile string; a path that would need an escape is refused. */
function quoted(path: string): string {
	if (!path.startsWith("/") || /["\\\n]/.test(path))
		throw new Error(`a profile cannot name the path ${path}`);
	return `"${path}"`;
}

const literals = (paths: string[]) =>
	paths.map((p) => `(literal ${quoted(p)})`).join(" ");

const subpaths = (paths: string[]) =>
	paths.map((p) => `(subpath ${quoted(p)})`).join(" ");

/** The profile text. A later rule wins, so the readable paths follow the hidden ones. */
export function profileText(p: SandboxPaths): string {
	if (p.hidden.length === 0) throw new Error("the profile hides no folder");
	const names = BLOCKED_SERVICES.names.map((n) => `(global-name "${n}")`);
	const prefixes = BLOCKED_SERVICES.prefixes.map(
		(x) => `(xpc-service-name-prefix "${x}")`,
	);
	return [
		"(version 1)",
		"(allow default)",
		"(deny network*)",
		`(deny mach-lookup ${[...names, ...prefixes].join(" ")})`,
		`(deny file-read-data file-write* ${subpaths(p.hidden)})`,
		`(allow file-read-data ${subpaths(p.readable)} ${literals(p.listable)})`,
		`(allow file-read-data file-write* ${subpaths([p.work])})`,
		"",
	].join("\n");
}

/** The three kinds of fetch that must fail inside the profile and work outside it. */
export const FETCHES = ["curl", "swift-package", "zig-fetch"] as const;

export interface FetchControl {
	name: string;
	inside_exit: number | null;
	/** The line of the output that names the cause, without paths. */
	inside_reason: string;
	outside_exit: number | null;
}

/** What each tool prints when it cannot resolve a host. */
const NO_HOST = /could not resolve host|UnknownHostName/i;

/** The output line that names a failed host lookup, or the last line when none does. */
export function fetchReason(text: string): string {
	const lines = text
		.split("\n")
		.map((l) => l.trim())
		.filter((l) => l.length > 0);
	const line = lines.find((l) => NO_HOST.test(l)) ?? lines.at(-1) ?? "";
	return line.replace(/(^|[\s'"])\/[^\s'"]+/g, "$1<path>").slice(0, 200);
}

/** Why the fetch controls do not prove the denial; none means they do. */
export function fetchFindings(controls: FetchControl[]): string[] {
	const out: string[] = [];
	const ran = new Map<string, FetchControl>(controls.map((c) => [c.name, c]));
	for (const name of FETCHES) {
		const c = ran.get(name);
		if (!c) {
			out.push(`${name}: the control did not run`);
			continue;
		}
		if (c.inside_exit === 0)
			out.push(`${name}: the fetch succeeded inside the profile`);
		else if (c.inside_exit === null || !NO_HOST.test(c.inside_reason))
			out.push(`${name}: the fetch failed for another reason than the network`);
		if (c.outside_exit !== 0)
			out.push(`${name}: the same fetch does not work outside the profile`);
	}
	return out;
}

export interface HiddenControl {
	label: string;
	/** The error code of a listing inside the profile, or "listed". */
	inside: string;
	/** Entries the same listing finds outside the profile; null when the folder is absent. */
	outside_entries: number | null;
}

/** Why the hidden-folder controls do not prove that no operator folder supplied an input. */
export function hiddenFindings(controls: HiddenControl[]): string[] {
	const out: string[] = [];
	if (!controls.some((c) => (c.outside_entries ?? 0) > 0))
		out.push("no hidden folder has an entry, so the controls prove nothing");
	for (const c of controls)
		if (c.outside_entries !== null && c.inside !== "EPERM")
			out.push(`${c.label}: the build could list it (${c.inside})`);
	return out;
}

/** A text with each path replaced by its label, longest path first. */
export function labelPaths(
	text: string,
	labels: Record<string, string>,
): string {
	return Object.entries(labels)
		.sort(([a], [b]) => b.length - a.length)
		.reduce((t, [path, label]) => t.replaceAll(path, label), text);
}
