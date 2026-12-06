// Snapshot the operator's YEN state so a capture run can prove it wrote none.
// Paths are hashed by content (files), target (symlinks) or type (sockets);
// a missing root is recorded as absent, and a difference fails the run.

import {
	existsSync,
	lstatSync,
	readdirSync,
	readFileSync,
	readlinkSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { sha256 } from "../../lib/rebuild-data";

/**
 * Relative to $HOME: the installed app's config, Application Support,
 * preferences, saved state, sessions and terminfo cache, the Debug domain, the
 * shell startup files and the ssh config. The state isolation rows
 * (`14-state-isolation.ts`) fail when a shared-Mac hash root is not covered here.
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

export type Snapshot = Map<string, string>;

function entry(path: string): string {
	const stat = lstatSync(path);
	if (stat.isSymbolicLink()) return `link:${readlinkSync(path)}`;
	if (stat.isSocket()) return "socket";
	if (stat.isFIFO()) return "fifo";
	if (stat.isDirectory()) return "dir";
	if (stat.isFile()) return `file:${stat.size}:${sha256(readFileSync(path))}`;
	return "other";
}

function walk(root: string, rel: string, out: Snapshot): void {
	const path = join(root, rel);
	let value: string;
	try {
		value = entry(path);
	} catch {
		value = "vanished";
	}
	out.set(rel, value);
	if (value !== "dir") return;
	for (const name of readdirSync(path).sort())
		walk(root, `${rel}/${name}`, out);
}

export function snapshotOperatorState(home: string = homedir()): Snapshot {
	const out: Snapshot = new Map();
	for (const root of OPERATOR_ROOTS) {
		if (existsSync(join(home, root)) || isLink(join(home, root)))
			walk(home, root, out);
		else out.set(root, "absent");
	}
	return out;
}

function isLink(path: string): boolean {
	try {
		return lstatSync(path).isSymbolicLink();
	} catch {
		return false;
	}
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
