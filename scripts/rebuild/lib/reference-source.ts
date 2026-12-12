// The bytes the reference build compiled for a generated-tree path
// (`_docs/16-rebuild.md` → Source inventory).
//
// The generated tree follows the overlays: `apply-overlays.sh` copies each
// YEN-owned file into it, so a shipping fix after the reference changes the
// tree's copy. A `source-files` row keeps the digest of the bytes the
// reference compiled. For a YEN-owned file those bytes are the overlay file at
// `app.commit`; a patched or inherited file has no such overlay, so a proof
// over it is counted unread only with the causes `mirrorChangeCauses` finds.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { sha256 } from "../../lib/rebuild-data";
import { REPO_ROOT } from "./host";

const MIRROR = "yen-terminal/ghostty";
const OVERLAYS = "yen-terminal/overlays";

/** The overlay file for a generated-tree path at `commit`, or null when the commit holds none. */
function overlayAt(commit: string, path: string): Buffer | null {
	const shown = spawnSync("git", ["show", `${commit}:${OVERLAYS}/${path}`], {
		cwd: REPO_ROOT,
		maxBuffer: 64 * 1024 * 1024,
	});
	return shown.status === 0 ? shown.stdout : null;
}

/**
 * The reference's bytes for `path`, accepted only by `digest`: the file of the
 * generated tree under `root`, or, when a later shipping change moved that
 * file on, the overlay file at `commit`. Null when the tree lacks the file or
 * neither source holds the recorded bytes.
 */
export function referenceBytes(
	root: string,
	commit: string,
	path: string,
	digest: string,
): Buffer | null {
	const full = join(root, MIRROR, path);
	if (!existsSync(full)) return null;
	const bytes = readFileSync(full);
	if (sha256(bytes) === digest) return bytes;
	const overlay = overlayAt(commit, path);
	return overlay && sha256(overlay) === digest ? overlay : null;
}

// ---- Tracked changes after the reference ----------------------------------
//
// A proof about the reference release stays true for the bytes it recorded,
// so a mirror file that has moved on is not re-read. It is accepted only when
// tracked data explains the move and the mirror holds the current version of
// that change:
// - `patch:<key>` for a plan entry that targets the file and was added or
//   changed after `app.commit` (its arguments or a payload file), when the
//   file holds the entry's current patched text;
// - `patch:<key>` for an entry removed after `app.commit`, when the file no
//   longer holds that entry's patched text;
// - `overlay:<path>` for an overlay file `app.commit` did not hold, when the
//   file's bytes equal it.
// A cause whose condition fails means the mirror holds another version of the
// change, and a difference with no cause is a dirty mirror: both stay findings.

const PLAN = "scripts/lib/overlay-patch-plan.json";
const PATCHES_DIR = "scripts/lib/patches";
const PAYLOAD = "@$PATCHES_DIR/";

export type PlanEntry = { target?: string; arguments?: string[] };

/** A tracked file's text in the checkout (`current`) or at the reference commit (`reference`). */
export interface TrackedReader {
	current(path: string): string | null;
	reference(path: string): string | null;
}

function gitShowText(commit: string, path: string): string | null {
	const shown = spawnSync("git", ["show", `${commit}:${path}`], {
		cwd: REPO_ROOT,
		maxBuffer: 64 * 1024 * 1024,
	});
	return shown.status === 0 ? shown.stdout.toString("utf8") : null;
}

/** The checkout and `commit` as a reader of tracked files. */
export function trackedReader(commit: string): TrackedReader {
	return {
		current: (path) => {
			const file = join(REPO_ROOT, path);
			return existsSync(file) ? readFileSync(file, "utf8") : null;
		},
		reference: (path) => gitShowText(commit, path),
	};
}

function readPlan(text: string | null): Record<string, PlanEntry> {
	return text ? (JSON.parse(text) as Record<string, PlanEntry>) : {};
}

/** The repository paths of an entry's payload files (`@$PATCHES_DIR/<name>`, joined by `:::`). */
function payloadPaths(entry: PlanEntry): string[] {
	const out: string[] = [];
	for (const arg of entry.arguments ?? [])
		for (const part of arg.split(":::"))
			if (part.startsWith(PAYLOAD))
				out.push(`${PATCHES_DIR}/${part.slice(PAYLOAD.length)}`);
	return out;
}

function entryChanged(
	read: (path: string) => string | null,
	readThen: (path: string) => string | null,
	now: PlanEntry | undefined,
	then: PlanEntry | undefined,
): boolean {
	if (!now || !then) return true;
	if (JSON.stringify(now) !== JSON.stringify(then)) return true;
	return payloadPaths(now).some((path) => read(path) !== readThen(path));
}

function flagValues(args: string[], flag: string): string[] {
	const out: string[] = [];
	args.forEach((arg, i) => {
		const value = args[i + 1];
		if (arg === flag && value !== undefined) out.push(value);
	});
	return out;
}

/** `patch-file.py`'s block value: inline text, or a payload file read whole. */
function blockText(
	value: string,
	read: (path: string) => string | null,
): string | { unchecked: string } {
	if (!value.startsWith("@")) return value;
	if (!value.startsWith(PAYLOAD))
		return { unchecked: `its block ${value} is not a payload file` };
	const text = read(`${PATCHES_DIR}/${value.slice(PAYLOAD.length)}`);
	return text ?? { unchecked: `its payload ${value} is missing` };
}

/** One text the patched file holds: a block anywhere, or a substring near an anchor. */
type Patched =
	| { kind: "block"; text: string }
	| { kind: "near"; anchor: string; window: number; text: string };

/**
 * The texts an entry leaves in its target, as `patch-file.py` writes them:
 * the exact mode's new block or the proximity mode's new substring near its
 * anchor, plus each `--extra-replace` new value. A form whose result cannot be
 * told from the file (an empty new text, another block source or mode) is
 * returned as unchecked with the reason.
 */
export function patchedTexts(
	entry: PlanEntry,
	read: (path: string) => string | null,
): Patched[] | { unchecked: string } {
	const args = entry.arguments ?? [];
	const main = mainText(args, read);
	if (!Array.isArray(main)) return main;
	const extra = extraTexts(args, read);
	return Array.isArray(extra) ? [...main, ...extra] : extra;
}

/** The exact mode's new block, or the proximity mode's new substring near its anchor. */
function mainText(
	args: string[],
	read: (path: string) => string | null,
): Patched[] | { unchecked: string } {
	const mode = flagValues(args, "--mode")[0];
	if (mode === "proximity") {
		const anchor = flagValues(args, "--proximity-anchor")[0];
		const text = flagValues(args, "--proximity-new")[0];
		const window = Number(flagValues(args, "--proximity-window")[0] ?? "5");
		if (!anchor || !text || !Number.isInteger(window))
			return { unchecked: "its proximity arguments are incomplete" };
		return [{ kind: "near", anchor, window, text }];
	}
	if (mode !== "exact")
		return { unchecked: `its mode ${String(mode)} is unknown` };
	const value = flagValues(args, "--new-block")[0];
	if (value === undefined) return { unchecked: "it has no --new-block" };
	const text = blockText(value, read);
	if (typeof text !== "string") return text;
	if (text.trim() === "") return { unchecked: "its new block is empty" };
	return [{ kind: "block", text }];
}

/** Each `--extra-replace` new value; an empty one (a deletion) leaves no text. */
function extraTexts(
	args: string[],
	read: (path: string) => string | null,
): Patched[] | { unchecked: string } {
	const out: Patched[] = [];
	for (const spec of flagValues(args, "--extra-replace")) {
		const at = spec.indexOf(":::");
		if (at < 0) return { unchecked: `its --extra-replace ${spec} has no :::` };
		const text = blockText(spec.slice(at + 3), read);
		if (typeof text !== "string") return text;
		// `patch-file.py` strips trailing newlines from an extra replacement.
		const trimmed = text.replace(/\n+$/, "");
		if (trimmed !== "") out.push({ kind: "block", text: trimmed });
	}
	return out;
}

/** Whether the file holds one patched text, by `patch-file.py`'s proximity rule. */
function holds(file: string, patched: Patched): boolean {
	if (patched.kind === "block") return file.includes(patched.text);
	const lines = file.split("\n");
	const anchor = lines.findIndex((line) => line.includes(patched.anchor));
	if (anchor < 0) return false;
	return lines
		.slice(anchor, anchor + patched.window + 1)
		.some((line) => line.includes(patched.text));
}

/** The tracked causes for a mirror path, and each cause whose condition the mirror fails. */
export interface MirrorCauses {
	causes: string[];
	problems: string[];
}

/** Why the mirror file does not hold the version of a plan entry's change the checkout makes, or null. */
function entryProblem(
	target: string,
	file: string,
	current: PlanEntry | undefined,
	before: PlanEntry | undefined,
	tracked: TrackedReader,
): string | null {
	if (!current) {
		const texts = patchedTexts(before as PlanEntry, tracked.reference);
		if (!Array.isArray(texts))
			return `the removed entry cannot be checked, because ${texts.unchecked}`;
		return texts.some((t) => holds(file, t))
			? "it still holds the removed entry's patched text"
			: null;
	}
	if (current.target !== target) return "the entry now targets another file";
	const texts = patchedTexts(current, tracked.current);
	if (!Array.isArray(texts))
		return `the current entry cannot be checked, because ${texts.unchecked}`;
	return texts.every((t) => holds(file, t))
		? null
		: "it lacks the entry's current patched text";
}

function staleProblem(path: string, cause: string, why: string): string {
	return `mirror file ${path} holds another version of ${cause} than the checkout's: ${why}; rebuild the mirror from the pinned engine`;
}

/**
 * The tracked changes after the reference commit that target the generated-tree
 * `path`, each checked against the mirror file's text `file`.
 */
export function mirrorChangeCauses(
	path: string,
	file: string,
	tracked: TrackedReader,
): MirrorCauses {
	const target = `ghostty/${path}`;
	const now = readPlan(tracked.current(PLAN));
	const then = readPlan(tracked.reference(PLAN));
	const causes: string[] = [];
	const problems: string[] = [];
	const keys = [...new Set([...Object.keys(now), ...Object.keys(then)])].sort();
	for (const key of keys) {
		const current = now[key];
		const before = then[key];
		if (![current?.target, before?.target].includes(target)) continue;
		if (!entryChanged(tracked.current, tracked.reference, current, before))
			continue;
		causes.push(`patch:${key}`);
		const why = entryProblem(target, file, current, before, tracked);
		if (why) problems.push(staleProblem(path, `patch:${key}`, why));
	}
	const overlayPath = `${OVERLAYS}/${path}`;
	const overlay = tracked.current(overlayPath);
	if (overlay !== null && tracked.reference(overlayPath) === null) {
		causes.push(`overlay:${overlayPath}`);
		if (overlay !== file)
			problems.push(
				staleProblem(
					path,
					`overlay:${overlayPath}`,
					"its bytes differ from the overlay file",
				),
			);
	}
	return { causes: causes.sort(), problems };
}

/** A proof over a mirror file that moved on with tracked causes; its lines were not re-read. */
export interface MirrorChange {
	kind: "line" | "search";
	path: string;
	where: string;
	causes: string[];
	reread: false;
}

/** What a reference proof may read for a mirror path. */
export type MirrorRead =
	| { state: "reference"; text: string }
	| { state: "changed"; causes: string[] }
	| { state: "stale"; problems: string[] }
	| { state: "unproven" };

/**
 * The reference's text for a mirror path; or the tracked causes that explain
 * why the mirror's copy moved on; or stale, when a cause's condition fails; or
 * unproven: no recorded digest, a missing file, or a difference no tracked
 * change explains.
 */
export function readMirror(
	root: string,
	commit: string,
	path: string,
	digest: string | undefined,
	causesFor: (path: string, file: string) => MirrorCauses,
): MirrorRead {
	if (!digest) return { state: "unproven" };
	const bytes = referenceBytes(root, commit, path, digest);
	if (bytes) return { state: "reference", text: bytes.toString("utf8") };
	if (!existsSync(join(root, MIRROR, path))) return { state: "unproven" };
	const found = causesFor(path, readFileSync(join(root, MIRROR, path), "utf8"));
	if (found.causes.length === 0) return { state: "unproven" };
	if (found.problems.length > 0)
		return { state: "stale", problems: found.problems };
	return { state: "changed", causes: found.causes };
}

/** Add a change once, keeping the list sorted. */
export function noteMirrorChange(
	changed: MirrorChange[],
	change: MirrorChange,
): void {
	const key = JSON.stringify(change);
	if (changed.some((c) => JSON.stringify(c) === key)) return;
	changed.push(change);
	changed.sort((a, b) =>
		`${a.path}\0${a.where}`.localeCompare(`${b.path}\0${b.where}`),
	);
}
