// The zmx build trace (`_docs/16-rebuild.md` → zmx and linked engines): the
// engine input id recomputed from the files `scripts/48-vendor-zmx.sh` hashes,
// and the attach-contract proofs, each a quoted line found by its text.
//
// The input id is a port of `engine_input_id()` in the recipe; tests/216
// requires it to equal the recipe's own `--print-input-id` and the baseline.

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { RECIPE } from "./zmx-source";

/** Fixed inputs the recipe adds after the overlays and the patch files. */
export const FIXED_INPUTS = [
	"scripts/lib/overlay-patch-plan.json",
	"scripts/lib/overlay-branding.sh",
	"scripts/lib/overlay-phases/01-branding.sh",
	"scripts/lib/overlay-phases/02-renames.sh",
	"scripts/lib/overlay-phases/05-emoji.sh",
	RECIPE,
] as const;

export const OVERLAY_SRC = "yen-terminal/overlays/src";
const PATCH_PLAN = "scripts/lib/overlay-patch-plan.json";
const ENGINE_TARGETS = ["ghostty/src/", "ghostty/build.zig", "ghostty/pkg/"];

function walkFiles(root: string, dir: string): string[] {
	const full = join(root, dir);
	if (!existsSync(full)) return [];
	const out: string[] = [];
	for (const name of readdirSync(full).sort()) {
		const rel = `${dir}/${name}`;
		const st = statSync(join(root, rel));
		if (st.isDirectory()) out.push(...walkFiles(root, rel));
		else if (name !== ".DS_Store") out.push(rel);
	}
	return out;
}

/** The patch files the plan aims at engine Zig sources, as the recipe selects them. */
export function planPatchFiles(planText: string): string[] {
	const plan = JSON.parse(planText) as Record<
		string,
		{ target: string; arguments: string[] }
	>;
	const out = new Set<string>();
	for (const entry of Object.values(plan)) {
		if (!ENGINE_TARGETS.some((t) => entry.target.startsWith(t))) continue;
		for (const arg of entry.arguments) {
			for (const m of arg.matchAll(/@\$PATCHES_DIR\/([^:]+)/g))
				out.add(`scripts/lib/patches/${m[1]}`);
		}
	}
	return [...out];
}

/** Every input file of the engine id, sorted as the recipe sorts them. */
export function inputFiles(root: string): string[] {
	const files = new Set<string>(walkFiles(root, OVERLAY_SRC));
	for (const f of planPatchFiles(readFileSync(join(root, PATCH_PLAN), "utf8")))
		files.add(f);
	for (const f of FIXED_INPUTS) files.add(f);
	return [...files].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export function sha256Hex(data: Uint8Array | string): string {
	return createHash("sha256").update(data).digest("hex");
}

/**
 * The engine input id from the engine pin and each input's bytes:
 * `engine-<commit[:12]>-<sha256(commit\narchive\n + rel\0digest\n ...)[:16]>`.
 */
export function engineInputId(
	commit: string,
	archive: string,
	files: { rel: string; bytes: Uint8Array }[],
): string {
	const h = createHash("sha256");
	h.update(`${commit}\n${archive}\n`);
	const sorted = [...files].sort((a, b) =>
		a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0,
	);
	for (const f of sorted) h.update(`${f.rel}\0${sha256Hex(f.bytes)}\n`);
	return `engine-${commit.slice(0, 12)}-${h.digest("hex").slice(0, 16)}`;
}

/** Read every input from `root`; a missing input fails as the recipe does. */
export function readInputs(root: string): { rel: string; bytes: Uint8Array }[] {
	return inputFiles(root).map((rel) => {
		const path = join(root, rel);
		if (!existsSync(path)) throw new Error(`engine input missing: ${rel}`);
		return { rel, bytes: new Uint8Array(readFileSync(path)) };
	});
}

// ------------------------------------------------------------ attach contract

export interface Proof {
	id: string;
	side: "app" | "zmx";
	file: string;
	line: number;
	text: string;
	says: string;
}

/** A proof's wanted text and what it shows; the generator finds the line. */
export interface ProofSpec {
	id: string;
	side: "app" | "zmx";
	file: string;
	text: string;
	says: string;
}

/** The first line holding `text`; zero or several matches fail. */
export function findLine(source: string, text: string, where: string): number {
	const lines = source.split("\n");
	const hits = lines.flatMap((l, i) => (l.includes(text) ? [i + 1] : []));
	if (hits.length !== 1)
		throw new Error(`${where}: "${text}" matches ${hits.length} lines, need 1`);
	return hits[0] as number;
}

/**
 * The attach contract, stated from the zmx source at the pin and the app
 * source at `app.commit`. Each spec names one line by its text.
 */
export const ATTACH_PROOFS: ProofSpec[] = [
	{
		id: "zmx.snapshot-is-vt",
		side: "zmx",
		file: "src/terminal.zig",
		text: "var vis_fmt = ghostty_vt.formatter.TerminalFormatter.init(term, .vt);",
		says: "The attach snapshot is VT text: the engine's formatter in `.vt` mode, not a library snapshot.",
	},
	{
		id: "zmx.snapshot-sent-as-output",
		side: "zmx",
		file: "src/loop.zig",
		text: "ipc.appendMessage(gpa, &client.write_buf, .Output, term_output)",
		says: "The daemon sends the snapshot to the attaching client as an ordinary Output message, the same tag as live PTY output.",
	},
	{
		id: "zmx.wire-tags-frozen",
		side: "zmx",
		file: "src/ipc.zig",
		text: '"ipc.Tag must stay non-exhaustive -- old daemons rely on `_` to ignore unknown tags",',
		says: "The client-daemon wire has frozen numeric tags and no version field; an unknown tag is ignored, never version-checked.",
	},
	{
		id: "zmx.client-writes-stdout",
		side: "zmx",
		file: "src/loop.zig",
		text: "try stdout_buf.appendSlice(gpa, msg.payload);",
		says: "The attach client appends each Output payload to its standard output unchanged, so the app reads the replay as PTY bytes.",
	},
	{
		id: "app.wraps-pane-in-attach",
		side: "app",
		file: "yen-terminal/overlays/src/termio/yen_session.zig",
		text: '"{s} attach {s} /bin/bash --noprofile --norc -c {s}",',
		says: "A persistent pane's command is `zmx attach <pane UUID>`, so the pane's PTY carries whatever that client prints.",
	},
	{
		id: "app.attaches-with-recorded-build",
		side: "app",
		file: "yen-terminal/overlays/src/termio/yen_session.zig",
		text: "/// The zmx build that started this pane's session. Attaching with the same",
		says: "The app attaches with the zmx build that started the session when its recorded copy still exists, so client and daemon match across updates.",
	},
	{
		id: "app.records-binary-copy",
		side: "app",
		file: "yen-terminal/overlays/macos/Sources/Features/Sessions/PersistentSessions.swift",
		text: "/// A digest-named copy of the bundled zmx under the socket directory. It",
		says: "The app keeps a digest-named copy of each bundled zmx beside the sockets and records per pane which copy started the session.",
	},
];

/** Locate each spec's line in its source text. */
export function locateProofs(
	specs: ProofSpec[],
	read: (side: "app" | "zmx", file: string) => string,
): Proof[] {
	return specs.map((s) => ({
		...s,
		line: findLine(read(s.side, s.file), s.text, `${s.side}:${s.file}`),
	}));
}

/** A path for display: relative to `base` when inside it. */
export function shownPath(base: string, path: string): string {
	const rel = relative(base, path);
	return rel.startsWith("..") ? path : rel;
}

/**
 * What the next release's app must accept from a daemon the reference
 * release started, each tied to the proofs or recipe edits that establish it.
 */
export const NEXT_RELEASE_ACCEPTS: { must: string; because: string[] }[] = [
	{
		must: "Attach to an old session with the recorded zmx copy that started it, not with the new bundled zmx, while that copy exists.",
		because: [
			"app.attaches-with-recorded-build",
			"app.records-binary-copy",
			"zmx.wire-tags-frozen",
		],
	},
	{
		must: "Accept the replay as VT text on the pane's PTY: no library snapshot (GHOSTSNP) crosses the client-daemon wire, so the engine's snapshot format version never matters to the app.",
		because: [
			"zmx.snapshot-is-vt",
			"zmx.snapshot-sent-as-output",
			"zmx.client-writes-stdout",
			"app.wraps-pane-in-attach",
		],
	},
	{
		must: "Accept unwrapped rows in the replay and re-wrap them at the pane's width.",
		because: ["zmx-patch:src/terminal.zig#1", "zmx-patch:src/terminal.zig#2"],
	},
	{
		must: "Read the session's tty path from <ZMX_DIR>/<name>.tty, which the old daemon wrote at start.",
		because: ["zmx-patch:src/daemonize.zig#1", "zmx-patch:src/daemonize.zig#2"],
	},
	{
		must: "If the recorded copy is gone, attach with a zmx whose wire tags match the old daemon's; a new zmx that changes a tag or adopts the library snapshot format needs its own migration.",
		because: ["zmx.wire-tags-frozen"],
	},
];
