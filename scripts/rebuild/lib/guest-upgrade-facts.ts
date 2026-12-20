// Host-side reading of an upgrade run's collection (`lib/guest-upgrade.ts`):
// the facts a record keeps, by snapshot label. Nothing here judges a row; the
// judge reads only these facts (`lib/guest-upgrade-judge.ts`).

import { createHash } from "node:crypto";

/** One tree entry: `<kind> <mode> <size> <sha256>`, or null when the path is absent. */
export type EntryFact = string | null;
/** One preference: `<plist type>|<sha256 of the defaults read text>`, or null when the key is absent. */
export type PrefFact = string | null;
export type ByLabel<T> = Record<string, T>;

/** The roots under the home whose whole subtree a record keeps. */
export const KEPT_SUBTREES = [
	".claude/local",
	".local/bin",
	".local/state/yen",
	".config/yen",
	".ssh",
	"Library/Application Support/com.yenchat.yen",
	"Library/Saved Application State/com.yenchat.yen.savedState",
];

/** A home path a record keeps whatever its folder: the file browser's own state, and crash reports of either build. */
export function keptByName(rel: string): boolean {
	return (
		/yazi/i.test(rel) ||
		/^Library\/Logs\/DiagnosticReports\/yen[^/]*$/i.test(rel) ||
		/^Library\/Preferences\/com\.yenchat\.[^/]*$/.test(rel)
	);
}

/** Unescape a snapshot path (`snap.pl` writes `\\`, `\t` and `\n`). */
function unescapePath(s: string): string {
	return s.replace(/\\(\\|t|n)/g, (_, c: string) =>
		c === "t" ? "\t" : c === "n" ? "\n" : "\\",
	);
}

/** The HOME entries of one `snap.pl` tree file: relative path → fact. */
export function homeTree(text: string): Map<string, string> {
	const out = new Map<string, string>();
	for (const line of text.split("\n")) {
		const f = line.split("\t");
		if (f.length !== 6 || f[4] !== "HOME") continue;
		const [kind, mode, size, sha] = f;
		out.set(unescapePath(f[5] as string), `${kind} ${mode} ${size} ${sha}`);
	}
	return out;
}

function inKept(rel: string, wanted: Set<string>): boolean {
	if (wanted.has(rel) || keptByName(rel)) return true;
	return KEPT_SUBTREES.some(
		(root) => rel === root || rel.startsWith(`${root}/`),
	);
}

/**
 * The entries a record keeps for each label: every wanted path (present or
 * absent), every entry under a kept subtree, and every entry kept by name.
 */
export function keptEntries(
	trees: ByLabel<Map<string, string>>,
	wanted: string[],
): Record<string, ByLabel<EntryFact>> {
	const want = new Set(wanted);
	const paths = new Set<string>(wanted);
	for (const tree of Object.values(trees))
		for (const rel of tree.keys()) if (inKept(rel, want)) paths.add(rel);
	const out: Record<string, ByLabel<EntryFact>> = {};
	for (const rel of [...paths].sort()) {
		out[rel] = Object.fromEntries(
			Object.entries(trees).map(([label, tree]) => [
				label,
				tree.get(rel) ?? null,
			]),
		);
	}
	return out;
}

/** The child names of each folder, for each label. */
export function childNames(
	trees: ByLabel<Map<string, string>>,
	dirs: string[],
): Record<string, ByLabel<string[] | null>> {
	const out: Record<string, ByLabel<string[] | null>> = {};
	for (const dir of [...new Set(dirs)].sort()) {
		out[dir] = {};
		for (const [label, tree] of Object.entries(trees)) {
			if (dir !== "." && !tree.has(dir)) {
				(out[dir] as ByLabel<string[] | null>)[label] = null;
				continue;
			}
			const prefix = dir === "." ? "" : `${dir}/`;
			const names = [...tree.keys()]
				.filter(
					(rel) =>
						rel !== "." &&
						rel.startsWith(prefix) &&
						!rel.slice(prefix.length).includes("/"),
				)
				.map((rel) => rel.slice(prefix.length))
				.sort();
			(out[dir] as ByLabel<string[] | null>)[label] = names;
		}
	}
	return out;
}

/** The `pk_N=<type>|<sha>|<key>` markers of one preference step: key → fact. */
export function prefKeys(kv: Map<string, string>): Map<string, string> {
	const out = new Map<string, string>();
	const n = Number(kv.get("pk_count") ?? "0");
	for (let i = 1; i <= n; i++) {
		const v = kv.get(`pk_${i}`) ?? "";
		const [type, sha, ...key] = v.split("|");
		if (type && sha && key.length > 0) out.set(key.join("|"), `${type}|${sha}`);
	}
	return out;
}

/** The facts of a set of keys for each label: key → label → fact. */
export function prefFacts(
	byLabel: ByLabel<Map<string, string>>,
	keys: string[],
): Record<string, ByLabel<PrefFact>> {
	const all = new Set(keys);
	for (const m of Object.values(byLabel)) for (const k of m.keys()) all.add(k);
	const out: Record<string, ByLabel<PrefFact>> = {};
	for (const key of [...all].sort()) {
		out[key] = Object.fromEntries(
			Object.entries(byLabel).map(([label, m]) => [label, m.get(key) ?? null]),
		);
	}
	return out;
}

/** One preference change line of `prefs-diff.js`: `{domain, key?, change}`. */
export interface DomainChange {
	domain: string;
	key?: string;
	change: string;
}

/** The changes of one `prefs-diff.js` output; throws without its end line. */
export function domainChanges(text: string): DomainChange[] {
	const out: DomainChange[] = [];
	let ended = false;
	for (const line of text.split("\n").filter(Boolean)) {
		const o = JSON.parse(line) as Record<string, unknown>;
		if (o.end === true) {
			ended = true;
			continue;
		}
		if (o.error) throw new Error("the preference diff failed in the guest");
		const change: DomainChange = {
			domain: String(o.domain),
			change: String(o.change),
		};
		if (o.key !== undefined) change.key = String(o.key);
		out.push(change);
	}
	if (!ended) throw new Error("the preference diff has no end line");
	return out;
}

/**
 * The values of the named keys in one `+show-config` output, in order, with
 * the guest home written as `$HOME`.
 */
export function showConfigValues(
	text: string,
	keys: string[],
	home: string,
): Record<string, string[]> {
	const want = new Set(keys);
	const out: Record<string, string[]> = Object.fromEntries(
		[...want].sort().map((k) => [k, [] as string[]]),
	);
	for (const line of text.split("\n")) {
		const m = /^([a-z0-9-]+) = (.*)$/.exec(line);
		if (!m || !want.has(m[1] as string)) continue;
		const value = home
			? (m[2] as string).split(home).join("$HOME")
			: (m[2] as string);
		(out[m[1] as string] as string[]).push(value);
	}
	return out;
}

/** The config keys a fixture config file sets, in file order without repeats. */
export function configKeysOf(text: string): string[] {
	const out: string[] = [];
	for (const line of text.split("\n")) {
		const m = /^\s*([a-z0-9-]+)\s*=/.exec(line);
		if (m && !out.includes(m[1] as string)) out.push(m[1] as string);
	}
	return out;
}

/** The markers of a step whose names start with `prefix`, without it. */
export function markersWith(
	kv: Map<string, string>,
	prefix = "",
): Record<string, string> {
	return Object.fromEntries(
		[...kv]
			.filter(([k]) => k.startsWith(prefix) && k !== "marker")
			.map(([k, v]) => [k.slice(prefix.length), v]),
	);
}

/** The home media folders the collection times. */
export const HOME_MEDIA_DIRS = ["Movies", "Movies/TV", "Music", "Pictures"];

/** `home-media.txt`: each media folder's birth and each launch's start, in seconds from the first launch. */
export function homeMediaOf(text: string): {
	dirs: Record<string, number | null>;
	launches: Record<string, number>;
} {
	const dirs: Record<string, number | null> = {};
	const launches: Record<string, number> = {};
	for (const line of text.split("\n").filter(Boolean)) {
		const m = /^(dir|launch) (\S+) (-?\d+|absent)$/.exec(line);
		if (!m || (m[1] === "launch" && m[3] === "absent"))
			throw new Error(`home media line ${line}`);
		const value = m[3] === "absent" ? null : Number(m[3]);
		if (m[1] === "dir") dirs[m[2] as string] = value;
		else launches[m[2] as string] = value as number;
	}
	return { dirs, launches };
}

/** One desktopFiles entry: each field as exported, `displayUUID` as presence only, the home as `$HOME`, data as a digest. */
export type WallpaperEntryFacts = Record<string, string | number | boolean>;

const DESKTOP_FILES_KEY =
	"<key>com.yenchat.yen.movingWallpaper.desktopFiles</key>";

function entryValue(
	type: string,
	body: string,
	home: string,
): string | number | boolean {
	if (type === "true" || type === "false") return type === "true";
	if (type === "integer" || type === "real") return Number(body);
	if (type === "data")
		return `sha256:${createHash("sha256")
			.update(Buffer.from(body.replace(/\s+/g, ""), "base64"))
			.digest("hex")}`;
	if (type === "string") {
		const text = body
			.replace(/&lt;/g, "<")
			.replace(/&gt;/g, ">")
			.replace(/&amp;/g, "&");
		return text === home || text.startsWith(`${home}/`)
			? `$HOME${text.slice(home.length)}`
			: text;
	}
	throw new Error(`unparsed desktopFiles value ${type}`);
}

/** One flat entry dictionary; any nested or unknown element fails closed. */
function entryOf(dict: string, home: string): WallpaperEntryFacts {
	const out: WallpaperEntryFacts = { displayUUID: false };
	const item =
		/\s*<key>([^<]*)<\/key>\s*(?:<(true|false)\/>|<(string|integer|real|data)>([^<]*)<\/\3>)/y;
	let at = 0;
	for (;;) {
		item.lastIndex = at;
		const m = item.exec(dict);
		if (!m) break;
		const key = m[1] as string;
		const value = entryValue((m[2] ?? m[3]) as string, m[4] ?? "", home);
		out[key] = key === "displayUUID" ? true : value;
		at = item.lastIndex;
	}
	if (dict.slice(at).trim() !== "")
		throw new Error("unparsed desktopFiles entry");
	return Object.fromEntries(
		Object.entries(out).sort(([x], [y]) => x.localeCompare(y)),
	);
}

/** The desktopFiles entries of an XML preferences export, or null when the key is absent. */
export function wallpaperEntriesOf(
	xml: string,
	home: string,
): WallpaperEntryFacts[] | null {
	const at = xml.indexOf(DESKTOP_FILES_KEY);
	if (at < 0) return null;
	const rest = xml.slice(at + DESKTOP_FILES_KEY.length).trimStart();
	if (rest.startsWith("<array/>")) return [];
	if (!rest.startsWith("<array>"))
		throw new Error("unparsed desktopFiles value");
	const end = rest.indexOf("</array>");
	if (end < 0) throw new Error("unparsed desktopFiles array");
	const body = rest.slice("<array>".length, end);
	const dicts = [...body.matchAll(/<dict>([\s\S]*?)<\/dict>/g)];
	if (body.replace(/<dict>[\s\S]*?<\/dict>/g, "").trim() !== "")
		throw new Error("unparsed desktopFiles array");
	return dicts.map((d) => entryOf(d[1] as string, home));
}
