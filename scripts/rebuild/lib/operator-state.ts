// Snapshot the operator's YEN state so a capture run can prove it wrote none.
// Paths are hashed by content (files), target (symlinks) or type (sockets);
// a missing root is recorded as absent, and a difference fails the run.

import { lstatSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { sha256 } from "../../lib/rebuild-data";

/**
 * Relative to $HOME: the installed app's config, Application Support,
 * preferences, saved state, sessions and terminfo cache, the Debug domain, the
 * shell startup files and the ssh config. `tests/565` fails when a YEN source
 * names a state path that is not covered here.
 */
export const OPERATOR_ROOTS = [
	".bash_login",
	".bash_profile",
	".bashrc",
	".config/yen",
	".local/state/yen/crash",
	".local/state/yen/ssh_cache",
	".local/state/yen/zmx",
	".profile",
	".ssh/config",
	".zlogin",
	".zprofile",
	".zshenv",
	".zshrc",
	"Library/Application Support/com.yenchat.yen",
	"Library/Preferences/com.yenchat.yen.debug.plist",
	"Library/Preferences/com.yenchat.yen.plist",
	"Library/Saved Application State/com.yenchat.yen.savedState",
];

/**
 * The native lane's test host is the Debug bundle (`com.yenchat.yen.debug`), so
 * a lane run writes this domain itself: for a lane it is the run's own identity,
 * not foreign state. A capture (`04`) still hashes it, because nothing there may
 * touch it. The operator's own Debug runs share the domain, which no override isolates.
 */
export const NATIVE_LANE_OWN_ROOTS: readonly string[] = [
	"Library/Preferences/com.yenchat.yen.debug.plist",
];

/** The roots a native lane must leave unchanged: every root but its own domain. */
export const NATIVE_LANE_ROOTS: readonly string[] = OPERATOR_ROOTS.filter(
	(root) => !NATIVE_LANE_OWN_ROOTS.includes(root),
);

export type Snapshot = Map<string, string>;

const SESSION_LOG = /\/\.local\/state\/yen\/zmx\/logs\/[^/]+\.log$/;
/** A session's daemon writes this line whenever its terminal is busy, whoever runs beside it. */
const PAGE_CAPACITY =
	/^\[\d+\] \[debug\] \(page_list\): adjusting page capacity=.*\n/gm;

function entry(path: string): string {
	const stat = lstatSync(path);
	if (stat.isSymbolicLink()) return `link:${readlinkSync(path)}`;
	if (stat.isSocket()) return "socket";
	if (stat.isFIFO()) return "fifo";
	if (stat.isDirectory()) return "dir";
	if (stat.isFile()) {
		const data = SESSION_LOG.test(path)
			? readFileSync(path, "latin1").replace(PAGE_CAPACITY, "")
			: readFileSync(path);
		return `file:${data.length}:${sha256(data)}`;
	}
	return "other";
}

function walk(root: string, rel: string, out: Snapshot): void {
	const path = join(root, rel);
	let value: string;
	try {
		value = entry(path);
	} catch (error) {
		// A file that is there and cannot be read would hide a change.
		const { code } = error as NodeJS.ErrnoException;
		if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
		value = "absent";
	}
	out.set(rel, value);
	if (value !== "dir") return;
	for (const name of readdirSync(path).sort())
		walk(root, `${rel}/${name}`, out);
}

export function snapshotOperatorState(
	home: string = homedir(),
	roots: readonly string[] = OPERATOR_ROOTS,
): Snapshot {
	const out: Snapshot = new Map();
	for (const root of roots) walk(home, root, out);
	return out;
}

/** Every path whose recorded value differs between two snapshots. */
export function diffSnapshots(before: Snapshot, after: Snapshot): string[] {
	const changed: string[] = [];
	for (const key of new Set([...before.keys(), ...after.keys()])) {
		if (before.get(key) !== after.get(key)) changed.push(key);
	}
	return changed.sort();
}

export function snapshotDigest(snapshot: Snapshot): string {
	return sha256(
		[...snapshot.entries()].map(([k, v]) => `${k}\t${v}`).join("\n"),
	);
}

export interface LaneSnapshot {
	foreign: Snapshot;
	own: Snapshot;
}

/** A native lane's two snapshots: the roots it must not change, and its own domain. */
export function snapshotLaneState(home: string = homedir()): LaneSnapshot {
	return {
		foreign: snapshotOperatorState(home, NATIVE_LANE_ROOTS),
		own: snapshotOperatorState(home, NATIVE_LANE_OWN_ROOTS),
	};
}
