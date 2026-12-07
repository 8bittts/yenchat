// Turn the raw output of one guest run into its committed record
// (`_docs/16-rebuild.md` → Reference runs in the guest). The record holds
// names, sizes, digests, key names and types, process names with parent links,
// socket paths and log lines, each with the guest's names replaced; the raw
// output stays in the scratch folder and only its digest manifest is kept.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { sha256 } from "../../lib/rebuild-data";
import {
	ancestors,
	descendants,
	diffSnapshots,
	type GuestNames,
	type KeychainItem,
	type ProcessLine,
	parseArgs,
	parseKeychainDump,
	parsePoll,
	parsePrefDiff,
	parsePs,
	parseSnapshot,
	sanitize,
	type TreeChange,
	valueShape,
} from "./guest-collect";
import { APP_PATH, SHIM_NAMES } from "./guest-run";

const ROOT_PREFIX: Record<string, string> = {
	HOME: "$HOME",
	TMP: "/private/tmp",
	DARWIN: "$DARWIN_USER",
	SHARED: "/Users/Shared",
};

function read(dir: string, name: string): string {
	const path = join(dir, name);
	if (!existsSync(path)) throw new Error(`collected file ${name} is missing`);
	return readFileSync(path, "utf8");
}

function readOptional(dir: string, name: string): string | null {
	const path = join(dir, name);
	return existsSync(path) ? readFileSync(path, "utf8") : null;
}

/** A snapshot key (`HOME/Library/x`) as a placeholder path (`$HOME/Library/x`). */
export function placeholderPath(key: string, names: GuestNames): string {
	const slash = key.indexOf("/");
	const label = key.slice(0, slash);
	const rest = key.slice(slash + 1);
	const prefix = ROOT_PREFIX[label];
	if (!prefix) throw new Error(`unknown snapshot root ${label}`);
	return sanitize(rest === "." ? prefix : `${prefix}/${rest}`, names);
}

export interface FileItem {
	path: string;
	change: TreeChange["change"];
	kind: string;
	size: number;
	mode: string;
	sha256: string;
}

function fileItems(changes: TreeChange[], names: GuestNames): FileItem[] {
	const out = new Map<string, FileItem>();
	for (const c of changes) {
		const path = placeholderPath(c.path, names);
		out.set(`${path}\u0000${c.change}`, {
			path,
			change: c.change,
			kind: c.kind,
			size: c.kind === "D" ? 0 : c.size,
			mode: c.mode,
			sha256: c.kind === "F" ? c.sha256 : "",
		});
	}
	return [...out.values()].sort((a, b) =>
		a.path + a.change < b.path + b.change ? -1 : 1,
	);
}

export interface KeychainShape {
	class: string;
	service: string;
	account: string;
	label: string;
}

const itemKey = (i: KeychainItem) =>
	`${i.class}|${i.service}|${i.account}|${i.label}`;

/** Keychain items in `after` and not in `before`, as shapes. */
const OWNED_SERVICE = /^com\.(?:apple|yenchat)\.[A-Za-z0-9.-]+$/;

export function addedKeychainItems(
	before: string,
	after: string,
): KeychainShape[] {
	const had = new Set(parseKeychainDump(before).map(itemKey));
	return parseKeychainDump(after)
		.filter((item) => !had.has(itemKey(item)))
		.map((item) => {
			const yen = item.service.startsWith("com.yenchat");
			return {
				class: item.class,
				// An Apple or YEN service identifier is a name, not a secret; keep it
				// so the reconciliation can tell whose item it is.
				service: OWNED_SERVICE.test(item.service)
					? item.service
					: valueShape(item.service),
				account: yen ? item.account : valueShape(item.account),
				label: valueShape(item.label),
			};
		})
		.sort((a, b) => (itemKey(a) < itemKey(b) ? -1 : 1));
}

const isAppProcess = (p: ProcessLine) =>
	p.comm.startsWith(`${APP_PATH}/`) || /(^|\/)zmx(-[0-9a-f]+)?$/.test(p.comm);

export interface ProcessNode {
	name: string;
	parent: string;
	executable: string;
	args: string;
}

/**
 * The app's process tree in one sample: the recorded pid with its
 * descendants, plus any process running from the bundle or a zmx binary
 * outside that tree (a detached session daemon) with its descendants.
 */
export function processTree(
	list: ProcessLine[],
	args: Map<number, string>,
	appPid: number,
	names: GuestNames,
): ProcessNode[] {
	const inTree = new Map<number, ProcessLine>();
	for (const p of descendants(list, appPid)) inTree.set(p.pid, p);
	for (const p of list.filter(isAppProcess)) {
		for (const d of descendants(list, p.pid)) inTree.set(d.pid, d);
	}
	const byPid = new Map(list.map((p) => [p.pid, p]));
	const nameOf = (p: ProcessLine | undefined) =>
		p ? sanitize(basename(p.comm), names) : "none";
	return [...inTree.values()]
		.map((p) => ({
			name: nameOf(p),
			parent:
				p.pid === appPid
					? "launchd"
					: inTree.has(p.ppid)
						? nameOf(byPid.get(p.ppid))
						: `outside:${nameOf(byPid.get(p.ppid))}`,
			executable: sanitize(p.comm, names),
			args: sanitize(args.get(p.pid) ?? "", names).slice(0, 300),
		}))
		.sort((a, b) =>
			a.parent + a.name + a.args < b.parent + b.name + b.args ? -1 : 1,
		);
}

/** Unix socket paths the given pids hold, from `lsof -nP -U`. */
export function socketPaths(
	lsof: string,
	pids: Set<number>,
	names: GuestNames,
): string[] {
	const out = new Set<string>();
	for (const line of lsof.split("\n").slice(1)) {
		const cols = line.trim().split(/\s+/);
		const pid = Number(cols[1]);
		if (!pids.has(pid)) continue;
		// Unix rows carry no NODE value, so NAME is the eighth column.
		const name = cols.slice(7).join(" ");
		if (name.startsWith("/")) out.add(sanitize(name, names));
	}
	return [...out].sort();
}

export interface ShimChain {
	shim: string;
	chain: string[];
	first_seconds: number;
	samples: number;
}

/** Each developer-tools shim process the poller saw, with its parent chain. */
const INSTALLER = /Install Command Line Developer Tools/;

/** A developer-tools shim: a shim name run from /usr/bin or the Command Line Tools. */
export function isShim(comm: string, shims: Set<string>): boolean {
	const base = basename(comm);
	if (!shims.has(base)) return false;
	return (
		comm.startsWith("/usr/bin/") ||
		comm === base ||
		comm.includes("CommandLineTools")
	);
}

export function shimChains(
	poll: string,
	launchEpoch: number,
	names: GuestNames,
): {
	chains: ShimChain[];
	installer_seen_seconds: number | null;
	samples: number;
} {
	const samples = parsePoll(poll);
	const shims = new Set(SHIM_NAMES);
	const chains = new Map<string, ShimChain>();
	let installer: number | null = null;
	for (const sample of samples) {
		const offset = Math.round((sample.at - launchEpoch) * 10) / 10;
		for (const p of sample.list) {
			if (installer === null && INSTALLER.test(p.comm)) installer = offset;
			if (!isShim(p.comm, shims)) continue;
			const chain = ancestors(sample.list, p.pid).map((x) =>
				sanitize(x.comm, names),
			);
			const key = chain.join(" < ");
			const seen = chains.get(key);
			if (seen) seen.samples += 1;
			else
				chains.set(key, {
					shim: basename(p.comm),
					chain,
					first_seconds: offset,
					samples: 1,
				});
		}
	}
	return {
		chains: [...chains.values()].sort(
			(a, b) => a.first_seconds - b.first_seconds,
		),
		installer_seen_seconds: installer,
		samples: samples.length,
	};
}

export interface LogSummary {
	process: string;
	subsystem: string;
	category: string;
	type: string;
	message: string;
	count: number;
}

/** The unified-log lines grouped by process, subsystem, category and normalized message. */
export function logSummary(
	ndjson: string,
	names: GuestNames,
	limit = 200,
): { lines: LogSummary[]; total: number; groups: number } {
	const groups = new Map<string, LogSummary>();
	let total = 0;
	for (const line of ndjson.split("\n")) {
		if (!line.startsWith("{")) continue;
		let row: Record<string, unknown>;
		try {
			row = JSON.parse(line) as Record<string, unknown>;
		} catch {
			throw new Error("log line is not JSON");
		}
		if (typeof row.eventMessage !== "string") continue;
		total += 1;
		const message = sanitize(row.eventMessage, names)
			.replace(/0x[0-9a-fA-F]+/g, "<hex>")
			.replace(/\b\d+\b/g, "N")
			.slice(0, 240);
		const entry: LogSummary = {
			process: sanitize(basename(String(row.processImagePath ?? "")), names),
			subsystem: String(row.subsystem ?? ""),
			category: String(row.category ?? ""),
			type: String(row.messageType ?? ""),
			message,
			count: 1,
		};
		const key = `${entry.process}|${entry.subsystem}|${entry.category}|${entry.type}|${message}`;
		const seen = groups.get(key);
		if (seen) seen.count += 1;
		else groups.set(key, entry);
	}
	return {
		lines: [...groups.values()].slice(0, limit),
		total,
		groups: groups.size,
	};
}

/** The digest manifest of every raw file the run collected. */
export function rawManifest(
	dir: string,
): { name: string; bytes: number; sha256: string }[] {
	const names = readdirSync(dir).sort();
	if (names.length === 0) throw new Error("collection is empty");
	return names.map((name) => {
		const data = readFileSync(join(dir, name));
		return { name, bytes: data.length, sha256: sha256(data) };
	});
}

/** Compare the pushed fixture's normalized digests with the committed manifest's file entries. */
export function fixtureMatch(
	normalized: string,
	committed: { path: string; kind: string; size: number; sha256: string }[],
): { files: number; mismatches: string[] } {
	const lines = normalized.split("\n").filter(Boolean);
	if (lines.at(-1) !== "END")
		throw new Error("fixture digest list has no END marker");
	const got = new Map<string, string>();
	for (const line of lines.slice(0, -1)) {
		const [size, sha, path] = line.split("\t");
		if (!size || !sha || !path)
			throw new Error("fixture digest line malformed");
		got.set(path, `${size}:${sha}`);
	}
	const want = committed.filter((e) => e.kind === "file");
	const mismatches: string[] = [];
	for (const entry of want) {
		if (got.get(entry.path) !== `${entry.size}:${entry.sha256}`)
			mismatches.push(entry.path);
	}
	for (const path of got.keys()) {
		if (!want.some((e) => e.path === path)) mismatches.push(`extra:${path}`);
	}
	return { files: got.size, mismatches };
}

export interface Collected {
	files: FileItem[];
	files_control: { path: string; change: string }[];
	prefs: unknown[];
	prefs_control: unknown[];
	keychain_added: KeychainShape[];
	processes: Record<string, ProcessNode[]>;
	sockets: Record<string, string[]>;
	windows: Record<string, unknown[]>;
	developer_tools: ReturnType<typeof shimChains>;
	logs: ReturnType<typeof logSummary>;
	crash: { yencrash: number; ips: number; ips_names: string[] };
	saved_state: { files: string[]; shapes: unknown[] };
	snapshot_warnings: Record<string, number>;
}

const SAMPLES = ["t10", "mid", "end", "after"] as const;

function windowRows(text: string, names: GuestNames): unknown[] {
	const rows = text
		.split("\n")
		.filter(Boolean)
		.map((l) => JSON.parse(l) as Record<string, unknown>);
	const end = rows.at(-1);
	if (end?.end !== true) throw new Error("window list has no end line");
	return rows
		.slice(0, -1)
		.map((w) => ({
			owner: sanitize(String(w.owner), names),
			name: sanitize(String(w.name), names),
			layer: w.layer,
			size: `${w.width}x${w.height}`,
		}))
		.sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));
}

function prefRows(text: string, names: GuestNames): unknown[] {
	return parsePrefDiff(sanitize(text, names));
}

/** Everything one run collected, parsed; throws on any missing or malformed part. */
export function collect(
	dir: string,
	names: GuestNames,
	launchEpoch: number,
): Collected {
	const snap = (label: string) => parseSnapshot(read(dir, `tree-${label}.txt`));
	const control = snap("control");
	const before = snap("before");
	const after = snap("after");
	const appPid = Number(read(dir, "app-pid.txt").trim());
	if (!Number.isInteger(appPid) || appPid <= 1)
		throw new Error("app pid missing");
	const processes: Record<string, ProcessNode[]> = {};
	const sockets: Record<string, string[]> = {};
	const windows: Record<string, unknown[]> = {};
	for (const sample of SAMPLES) {
		const list = parsePs(read(dir, `ps-${sample}.txt`));
		const args = parseArgs(read(dir, `args-${sample}.txt`));
		processes[sample] = processTree(list, args, appPid, names);
		const pids = new Set<number>([appPid]);
		for (const p of list)
			if (
				descendants(list, appPid).some((d) => d.pid === p.pid) ||
				isAppProcess(p)
			)
				pids.add(p.pid);
		sockets[sample] = socketPaths(read(dir, `lsof-${sample}.txt`), pids, names);
		windows[sample] = windowRows(read(dir, `windows-${sample}.txt`), names);
	}
	const shapes = read(dir, "plist-shapes.txt")
		.split("\n")
		.filter(Boolean)
		.map((l) => JSON.parse(sanitize(l, names)) as Record<string, unknown>);
	if (shapes.at(-1)?.end !== true)
		throw new Error("plist shapes have no end line");
	const ips = read(dir, "crash-ips.txt").split("\n").filter(Boolean);
	const savedLs = read(dir, "saved-state-ls.txt");
	return {
		files: fileItems(diffSnapshots(before, after), names),
		files_control: fileItems(diffSnapshots(control, before), names).map(
			(f) => ({ path: f.path, change: f.change }),
		),
		prefs: prefRows(read(dir, "prefs-run.txt"), names),
		prefs_control: prefRows(read(dir, "prefs-control.txt"), names),
		keychain_added: addedKeychainItems(
			read(dir, "keychain-before.txt"),
			read(dir, "keychain-after.txt"),
		),
		processes,
		sockets,
		windows,
		developer_tools: shimChains(read(dir, "poll.txt"), launchEpoch, names),
		logs: logSummary(readOptional(dir, "log.ndjson") ?? "", names),
		crash: {
			yencrash: read(dir, "crash-yencrash.txt").split("\n").filter(Boolean)
				.length,
			ips: ips.length,
			ips_names: ips
				.map((p) =>
					sanitize(basename(p), names).replace(
						/\d{4}-\d{2}-\d{2}-\d{6}/,
						"<time>",
					),
				)
				.filter((n) => /yen|zmx/i.test(n)),
		},
		saved_state: {
			files:
				savedLs.trim() === "absent"
					? []
					: savedLs
							.split("\n")
							.slice(1)
							.filter(Boolean)
							.map((l) => {
								const cols = l.trim().split(/\s+/);
								return `${cols.slice(8).join(" ")} ${cols[4]}`;
							}),
			shapes: shapes.slice(0, -1).map((s) => ({
				file: String(s.file).replace(
					/^.*\/(com\.yenchat\.yen\.savedState\/|prefs-after\/)/,
					"$1",
				),
				shape: s.shape,
			})),
		},
		snapshot_warnings: {
			control: control.warnings,
			before: before.warnings,
			after: after.warnings,
		},
	};
}
