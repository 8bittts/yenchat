// The derivation of a patched inherited copy in the tracked host
// (`_docs/16-rebuild.md` → Tracked host): a unified diff from the pinned
// upstream blob to the copy. `applyDiff` applies it exactly, with no fuzz, in
// either direction, so a copy edited by hand or an upstream file that moved
// fails instead of being merged.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** The git blob id of a file's bytes. */
export function gitBlobId(data: Uint8Array): string {
	const h = createHash("sha1");
	h.update(`blob ${data.length}\0`);
	h.update(data);
	return h.digest("hex");
}

interface Hunk {
	oldStart: number;
	oldCount: number;
	newStart: number;
	newCount: number;
	lines: { op: " " | "-" | "+"; text: string }[];
}

function splitLines(text: string): string[] {
	return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

function hunkHeader(raw: string): Hunk | null {
	const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(raw);
	if (!header) return null;
	return {
		oldStart: Number(header[1]),
		oldCount: Number(header[2] ?? 1),
		newStart: Number(header[3]),
		newCount: Number(header[4] ?? 1),
		lines: [],
	};
}

/** Add one body line to a hunk; `\ No newline` strips the previous line's newline. */
function addLine(hunk: Hunk, raw: string): void {
	if (raw.startsWith("\\")) {
		const last = hunk.lines.at(-1);
		if (last) last.text = last.text.replace(/\n$/, "");
		return;
	}
	const op = raw[0];
	if (op !== " " && op !== "-" && op !== "+")
		throw new Error(`malformed diff line: ${raw.slice(0, 40)}`);
	hunk.lines.push({ op, text: raw.slice(1) });
}

function parseHunks(diff: string): Hunk[] {
	const hunks: Hunk[] = [];
	let current: Hunk | null = null;
	for (const raw of splitLines(diff)) {
		const header = hunkHeader(raw);
		if (header) {
			current = header;
			hunks.push(header);
		} else if (current) addLine(current, raw);
	}
	if (hunks.length === 0) throw new Error("diff holds no hunk");
	return hunks;
}

/**
 * Apply a unified diff to `text`. `reverse` turns the new side back into the
 * old side. Throws when any hunk's context or removed lines do not match.
 */
export function applyDiff(
	text: string,
	diff: string,
	reverse: boolean,
): string {
	const src = splitLines(text);
	const out: string[] = [];
	let at = 0;
	for (const hunk of parseHunks(diff)) {
		const from = hunk.lines.filter(
			(l) => l.op === " " || l.op === (reverse ? "+" : "-"),
		);
		const to = hunk.lines.filter(
			(l) => l.op === " " || l.op === (reverse ? "-" : "+"),
		);
		// A side with zero lines names the line after which the hunk applies.
		const [first, count] = reverse
			? [hunk.newStart, hunk.newCount]
			: [hunk.oldStart, hunk.oldCount];
		const start = count === 0 ? first : first - 1;
		if (start < at) throw new Error("diff hunks overlap");
		for (let i = 0; i < from.length; i += 1) {
			if (src[start + i] !== from[i]?.text)
				throw new Error(`hunk at line ${start + 1} does not apply`);
		}
		out.push(...src.slice(at, start), ...to.map((l) => l.text));
		at = start + from.length;
	}
	out.push(...src.slice(at));
	return out.join("");
}

/** A unified diff from `before` to `after`, labeled with both paths; null when equal. */
export function makeDiff(
	before: Uint8Array,
	after: Uint8Array,
	beforeLabel: string,
	afterLabel: string,
): string | null {
	const dir = mkdtempSync(join(tmpdir(), "tracked-diff-"));
	try {
		writeFileSync(join(dir, "a"), before);
		writeFileSync(join(dir, "b"), after);
		const r = spawnSync(
			"/usr/bin/diff",
			[
				"-U0",
				"--label",
				`a/${beforeLabel}`,
				"--label",
				`b/${afterLabel}`,
				"a",
				"b",
			],
			{ cwd: dir, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
		);
		if (r.status === 0) return null;
		if (r.status !== 1) throw new Error(`diff exited ${r.status}: ${r.stderr}`);
		return r.stdout;
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}
