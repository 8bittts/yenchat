// The state a replay driver prints, normalized, and the comparison of two
// states (`_docs/16-rebuild.md` → VT core replay). A difference names its kind
// and its position, so a negative control can require the reason it fails for.

import { canonicalJson, sha256 } from "../../lib/rebuild-data";

/** One non-empty cell: column, text, width, resolved style, link, protected, semantic content, cell background. */
export type Cell = [
	number,
	string,
	number,
	string | null,
	string | null,
	number,
	number,
	string | null,
];

export interface Row {
	/** wrap, wrap continuation, semantic prompt */
	f: [number, number, number];
	c: Cell[];
}

export interface State {
	size: [number, number];
	/** x, y, pending wrap, visible */
	cursor: [number, number, number, number];
	screen: number;
	scrollback: number;
	kitty_keyboard: number;
	mouse_tracking: number;
	ground: number;
	processing_error: number;
	title: string;
	pwd: string;
	colors: string[];
	palette_default_sha256: string;
	palette: Record<string, string>;
	modes: Record<string, number | string>;
	kitty: unknown;
	rows: Row[];
	pen: string | null;
	replies: string;
	events: string[];
}

interface RawState
	extends Omit<State, "rows" | "pen" | "events" | "palette_default_sha256"> {
	palette_default: string;
	rows: { f: [number, number, number]; c: (string | number | null)[][] }[];
	pen: number;
	styles: [string | null, string | null, string | null, number][];
	links: string[];
	events: string;
}

function styleText(
	s: [string | null, string | null, string | null, number],
): string {
	return `fg=${s[0]} bg=${s[1]} ul=${s[2]} flags=${s[3]}`;
}

/** The driver's JSON with style and link indexes resolved, so states compare by value. */
export function normalizeState(json: string): State {
	const raw = JSON.parse(json) as RawState;
	const style = (i: number) => {
		if (i === 0) return null;
		const s = raw.styles[i - 1];
		if (!s) throw new Error(`style index ${i} is not in the table`);
		return styleText(s);
	};
	const link = (i: number) => {
		if (i < 0) return null;
		const l = raw.links[i];
		if (l === undefined) throw new Error(`link index ${i} is not in the table`);
		return l;
	};
	const { styles: _s, links: _l, palette_default, ...rest } = raw;
	return {
		...rest,
		palette_default_sha256: sha256(palette_default),
		pen: style(raw.pen),
		events: raw.events.split("\n").filter((l) => l.length > 0),
		rows: raw.rows.map((r) => ({
			f: r.f,
			c: r.c.map((c) => [
				c[0] as number,
				c[1] as string,
				c[2] as number,
				style(c[3] as number),
				link(c[4] as number),
				c[5] as number,
				c[6] as number,
				(c[7] as string | null) ?? null,
			]),
		})),
	};
}

export function stateDigest(s: State): string {
	return sha256(canonicalJson(s));
}

export type DifferenceKind =
	| "exit"
	| "size"
	| "cursor"
	| "screen"
	| "scrollback"
	| "row-count"
	| "row-flags"
	| "cell-missing"
	| "cell-text"
	| "cell-width"
	| "cell-style"
	| "cell-link"
	| "cell-attributes"
	| "reply-missing"
	| "reply-extra"
	| "reply-changed"
	| "events"
	| "modes"
	| "colors"
	| "palette"
	| "title"
	| "pwd"
	| "kitty"
	| "pen"
	| "flags";

export interface Difference {
	kind: DifferenceKind;
	where: string;
	a: unknown;
	b: unknown;
}

const same = (x: unknown, y: unknown) =>
	JSON.stringify(x) === JSON.stringify(y);

function cellDifferences(y: number, a: Row, b: Row): Difference[] {
	const out: Difference[] = [];
	if (!same(a.f, b.f))
		out.push({ kind: "row-flags", where: `row ${y}`, a: a.f, b: b.f });
	const byX = (r: Row) => new Map(r.c.map((c) => [c[0], c]));
	const ma = byX(a);
	const mb = byX(b);
	const xs = [...new Set([...ma.keys(), ...mb.keys()])].sort((p, q) => p - q);
	for (const x of xs) {
		const ca = ma.get(x);
		const cb = mb.get(x);
		const where = `row ${y} col ${x}`;
		if (!ca || !cb) {
			out.push({ kind: "cell-missing", where, a: ca ?? null, b: cb ?? null });
			continue;
		}
		const fields: [DifferenceKind, number[]][] = [
			["cell-text", [1]],
			["cell-width", [2]],
			["cell-style", [3, 7]],
			["cell-link", [4]],
			["cell-attributes", [5, 6]],
		];
		for (const [kind, idx] of fields) {
			const va = idx.map((i) => ca[i]);
			const vb = idx.map((i) => cb[i]);
			if (!same(va, vb)) out.push({ kind, where, a: va, b: vb });
		}
	}
	return out;
}

function replyDifferences(a: string, b: string): Difference[] {
	if (a === b) return [];
	const n = Math.min(a.length, b.length);
	let i = 0;
	while (i < n && a[i] === b[i]) i++;
	const at = Math.floor(i / 2);
	const kind: DifferenceKind =
		i === b.length
			? "reply-missing"
			: i === a.length
				? "reply-extra"
				: "reply-changed";
	return [
		{
			kind,
			where: `reply byte ${at}`,
			a: `${a.length / 2} bytes`,
			b: `${b.length / 2} bytes`,
		},
	];
}

function scalarDifferences(a: State, b: State): Difference[] {
	const out: Difference[] = [];
	const scalar: [DifferenceKind, keyof State][] = [
		["size", "size"],
		["cursor", "cursor"],
		["screen", "screen"],
		["scrollback", "scrollback"],
		["flags", "kitty_keyboard"],
		["flags", "mouse_tracking"],
		["flags", "ground"],
		["flags", "processing_error"],
		["title", "title"],
		["pwd", "pwd"],
		["colors", "colors"],
		["palette", "palette_default_sha256"],
		["palette", "palette"],
		["kitty", "kitty"],
		["pen", "pen"],
	];
	for (const [kind, key] of scalar)
		if (!same(a[key], b[key]))
			out.push({ kind, where: String(key), a: a[key], b: b[key] });
	const modes = [
		...new Set([...Object.keys(a.modes), ...Object.keys(b.modes)]),
	].sort();
	for (const m of modes)
		if (!same(a.modes[m], b.modes[m]))
			out.push({
				kind: "modes",
				where: `mode ${m}`,
				a: a.modes[m],
				b: b.modes[m],
			});
	const events = Math.max(a.events.length, b.events.length);
	for (let i = 0; i < events; i++)
		if (a.events[i] !== b.events[i]) {
			out.push({
				kind: "events",
				where: `event ${i}`,
				a: a.events[i] ?? null,
				b: b.events[i] ?? null,
			});
			break;
		}
	return out;
}

/**
 * Every difference between two states: scalars, modes, the first differing
 * event, replies by first differing byte, then rows aligned from the top of
 * the scrollback, cell by cell. A side whose driver did not exit 0 compares by
 * exit status only.
 */
export function compareStates(
	a: { exit: number; state: State | null },
	b: { exit: number; state: State | null },
): Difference[] {
	if (a.exit !== b.exit || !a.state || !b.state)
		return a.exit === b.exit && !a.state && !b.state
			? []
			: [{ kind: "exit", where: "driver", a: a.exit, b: b.exit }];
	const sa = a.state;
	const sb = b.state;
	const out = [
		...scalarDifferences(sa, sb),
		...replyDifferences(sa.replies, sb.replies),
	];
	if (sa.rows.length !== sb.rows.length)
		out.push({
			kind: "row-count",
			where: "rows",
			a: sa.rows.length,
			b: sb.rows.length,
		});
	const n = Math.min(sa.rows.length, sb.rows.length);
	for (let y = 0; y < n; y++)
		out.push(...cellDifferences(y, sa.rows[y] as Row, sb.rows[y] as Row));
	return out;
}

/** One line per difference, naming the stream, the chunking, the kind and the position. */
export function describe(
	stream: string,
	chunking: string,
	d: Difference,
): string {
	return `${stream}|${chunking}|${d.kind}|${d.where}`;
}
