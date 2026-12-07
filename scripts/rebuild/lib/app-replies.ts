// The terminal queries whose replies the 1.313 app and the direct VT pane
// are compared on (`_docs/16-rebuild.md` → VT core replay → App query
// replies). The list is declared once here: the zsh first-prompt fragment
// that sends each query and reads its reply, the grammar that decides whether
// a reply's bytes may enter a record, and the reader of the fragment's output
// all come from it.

import { sha256 } from "../../lib/rebuild-data";

const ESC = "\x1b";
const CSI = `${ESC}[`;
const OSC = `${ESC}]`;
const DCS = `${ESC}P`;
const ST = `${ESC}\\`;

export interface Query {
	/** A stable lowercase name; it becomes a row key and a marker. */
	name: string;
	/** What the query asks, in words. */
	asks: string;
	/** The exact bytes the fragment writes to its tty. */
	bytes: string;
	/** One reply's grammar, matched from a position (sticky, no anchors). */
	grammar: RegExp;
}

/** The text form of a grammar: `\x1b` and the other control bytes as `\xNN`. */
const g = (source: string) => new RegExp(source, "y");
const ESC_RE = "\\x1b";
const ST_RE = `${ESC_RE}\\\\`;
const RGB = "rgb:[0-9a-f]{2,4}/[0-9a-f]{2,4}/[0-9a-f]{2,4}";
const OSC_END = `(?:\\x07|${ST_RE})`;

const mode = (number: number, what: string): Query => ({
	name: `mode-${number}`,
	asks: `DECRQM for private mode ${number} (${what})`,
	bytes: `${CSI}?${number}$p`,
	grammar: g(`${ESC_RE}\\[\\?${number};[0-4]\\$y`),
});

/** Hex digits in either case: terminals answer XTGETTCAP names in upper case. */
const anyCase = (hex: string) =>
	[...hex]
		.map((c) => (/[a-f]/.test(c) ? `[${c}${c.toUpperCase()}]` : c))
		.join("");

const tcap = (cap: string): Query => {
	const hex = Buffer.from(cap, "latin1").toString("hex");
	return {
		name: `xtgettcap-${cap.toLowerCase()}`,
		asks: `XTGETTCAP for the ${cap} capability`,
		bytes: `${DCS}+q${hex}${ST}`,
		grammar: g(
			`${ESC_RE}P[01]\\+r(?:${anyCase(hex)}(?:=[0-9A-Fa-f]{0,256})?)?${ST_RE}`,
		),
	};
};

const rqss = (name: string, setting: string, final: string): Query => ({
	name: `decrqss-${name}`,
	asks: `DECRQSS for ${setting}`,
	bytes: `${DCS}$q${final}${ST}`,
	grammar: g(`${ESC_RE}P[01]\\$r(?:[0-9;:]{0,128}${final})?${ST_RE}`),
});

const color = (name: string, ps: string, asks: string): Query => ({
	name,
	asks,
	bytes: `${OSC}${ps};?${ST}`,
	grammar: g(`${ESC_RE}\\]${ps};${RGB}${OSC_END}`),
});

/** The queries, in the order the fragment sends them. */
export const QUERIES: Query[] = [
	{
		name: "xtversion",
		asks: "XTVERSION, the terminal's name and version",
		bytes: `${CSI}>q`,
		grammar: g(`${ESC_RE}P>\\|[\\x20-\\x7e]{1,64}?${ST_RE}`),
	},
	{
		name: "da1",
		asks: "primary device attributes",
		bytes: `${CSI}c`,
		grammar: g(`${ESC_RE}\\[\\?[0-9;]{1,64}c`),
	},
	{
		name: "da2",
		asks: "secondary device attributes",
		bytes: `${CSI}>c`,
		grammar: g(`${ESC_RE}\\[>[0-9;]{1,64}c`),
	},
	{
		name: "da3",
		asks: "tertiary device attributes",
		bytes: `${CSI}=c`,
		grammar: g(`${ESC_RE}P!\\|[0-9A-Fa-f]{0,16}${ST_RE}`),
	},
	{
		name: "dsr-status",
		asks: "device status report (operating status)",
		bytes: `${CSI}5n`,
		grammar: g(`${ESC_RE}\\[[0-9]n`),
	},
	{
		name: "dsr-cursor",
		asks: "cursor position report",
		bytes: `${CSI}6n`,
		grammar: g(`${ESC_RE}\\[[0-9]{1,4};[0-9]{1,4}R`),
	},
	{
		name: "dsr-cursor-dec",
		asks: "DEC extended cursor position report",
		bytes: `${CSI}?6n`,
		grammar: g(`${ESC_RE}\\[\\?[0-9]{1,4};[0-9]{1,4}(?:;[0-9]{1,4})?R`),
	},
	mode(2026, "synchronized output"),
	mode(2004, "bracketed paste"),
	mode(1004, "focus reports"),
	mode(1, "cursor keys"),
	mode(1049, "alternate screen"),
	mode(2027, "grapheme clustering"),
	mode(2031, "color-scheme reports"),
	{
		name: "color-scheme",
		asks: "the color-scheme report itself (CSI ? 996 n)",
		bytes: `${CSI}?996n`,
		grammar: g(`${ESC_RE}\\[\\?997;[12]n`),
	},
	{
		name: "kitty-keyboard",
		asks: "the Kitty keyboard protocol flags",
		bytes: `${CSI}?u`,
		grammar: g(`${ESC_RE}\\[\\?[0-9]{1,3}u`),
	},
	tcap("TN"),
	tcap("colors"),
	rqss("sgr", "the SGR pen", "m"),
	rqss("margins", "the top and bottom margins", "r"),
	rqss("cursor-style", "the cursor style", " q"),
	color("color-foreground", "10", "the default foreground color"),
	color("color-background", "11", "the default background color"),
	color("color-cursor", "12", "the cursor color"),
	{
		name: "palette-1",
		asks: "palette entry 1",
		bytes: `${OSC}4;1;?${ST}`,
		grammar: g(`${ESC_RE}\\]4;1;${RGB}${OSC_END}`),
	},
	{
		name: "kitty-graphics",
		asks: "the Kitty graphics support query (a=q, one RGB pixel, direct)",
		bytes: `${ESC}_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA${ST}`,
		grammar: g(`${ESC_RE}_Gi=31;[\\x20-\\x7e]{0,128}?${ST_RE}`),
	},
	{
		name: "text-area-cells",
		asks: "the text area size in cells (CSI 18 t)",
		bytes: `${CSI}18t`,
		grammar: g(`${ESC_RE}\\[8;[0-9]{1,4};[0-9]{1,4}t`),
	},
];

/** The queries the list leaves out on purpose, each with its reason. */
export const LEFT_OUT: { query: string; reason: string }[] = [
	{
		query: "OSC 52 clipboard read",
		reason:
			"its answer is the clipboard's content, which no record may hold, and in the guest it would touch the pasteboard",
	},
	{
		query: "CSI 21 t and CSI 20 t (window title and icon label reports)",
		reason: "the answer echoes a title, which can carry a path or a host name",
	},
	{
		query:
			"CSI 14 t, CSI 16 t and CSI 15 t (text area, cell and screen size in pixels)",
		reason:
			"the answer depends on the screen's pixels: the display scale, the font and the window",
	},
	{
		query: "CSI 19 t (screen size in cells)",
		reason: "the answer depends on the display the window is on",
	},
	{
		query: "DECRQCRA (rectangle checksum)",
		reason: "the answer depends on what the screen shows, not on the handler",
	},
];

/** Seconds the reader waits for a reply's first byte, then for each next byte. */
export interface ReaderWaits {
	first: number;
	quiet: number;
}
export const READER_WAITS: ReaderWaits = { first: 2, quiet: 0.3 };
/** The most hex digits one reply may hold before the reader stops. */
export const MAX_REPLY_HEX = 1024;

/** The digest of the query list, so a record made with another list fails. */
export function queriesDigest(): string {
	return sha256(
		JSON.stringify(QUERIES.map((q) => [q.name, q.bytes, q.grammar.source])),
	);
}

/** The digest of the fragment with its folder written as `/<dir>`, so records made in two folders compare. */
export function fragmentDigest(waits: ReaderWaits = READER_WAITS): string {
	return sha256(repliesRcFragment("/yen-replies-dir", waits));
}

/** Every byte as a zsh `printf %b` octal escape, so the single-quoted word is always safe. */
function octal(bytes: string): string {
	return [...Buffer.from(bytes, "latin1")]
		.map((b) => `\\0${b.toString(8).padStart(3, "0")}`)
		.join("");
}

const NAME = /^[a-z0-9][a-z0-9-]{0,40}$/;

/**
 * The zsh fragment the probe appends to the pane shell's `.zshrc`. At the
 * first prompt it drains pending input, puts the tty in raw mode without
 * echo, clears the screen and homes the cursor, then for each query writes
 * the bytes to the tty and reads the reply one byte at a time: up to
 * `waits.first` seconds for the first byte, then while a byte arrives within
 * `waits.quiet` seconds. It writes `replies.txt` (one `<name> <hex>|none`
 * line per query) and then `replies-complete` into `dir`, and restores the tty.
 */
export function repliesRcFragment(
	dir: string,
	waits: ReaderWaits = READER_WAITS,
): string {
	if (!/^\/[\w./-]+$/.test(dir)) throw new Error("unsafe folder");
	for (const w of [waits.first, waits.quiet])
		if (!(w > 0 && w <= 10)) throw new Error("bad reader wait");
	for (const q of QUERIES)
		if (!NAME.test(q.name)) throw new Error(`bad query name ${q.name}`);
	const list = QUERIES.map((q) => `  ${q.name} '${octal(q.bytes)}'`).join("\n");
	return `_yen_reply_queries=(
${list}
)
_yen_probe_replies() {
  [[ -e "${dir}/replies-started" ]] && return
  : > "${dir}/replies-started"
  local LC_ALL=C saved c h out n q
  saved=$(stty -g < /dev/tty)
  stty raw -echo < /dev/tty
  while read -rsk1 -t ${waits.quiet} c; do :; done
  printf '%b' '\\0033[2J\\0033[H' > /dev/tty
  {
    for n q in "\${_yen_reply_queries[@]}"; do
      printf '%b' "$q" > /dev/tty
      out=""
      if read -rsk1 -t ${waits.first} c; then
        printf -v h '%02x' "'$c"; out+=$h
        while (( \${#out} < ${MAX_REPLY_HEX} )) && read -rsk1 -t ${waits.quiet} c; do
          printf -v h '%02x' "'$c"; out+=$h
        done
      fi
      print -r -- "$n \${out:-none}"
    done
  } > "${dir}/replies.txt"
  stty "$saved" < /dev/tty
  : > "${dir}/replies-complete"
}
typeset -ga precmd_functions
precmd_functions+=(_yen_probe_replies)
`;
}

/**
 * What a record holds for one query: the replies, each matching the query's
 * grammar, in the order they arrived (an empty list when none arrived), or,
 * when the bytes are not a sequence of grammar matches, only a class and the
 * byte count.
 */
export type Outcome =
	| { replies: string[] }
	| { class: "unmatched"; bytes: number };

const latin1 = (hex: string) => Buffer.from(hex, "hex").toString("latin1");
const toHex = (text: string) => Buffer.from(text, "latin1").toString("hex");

/** Split reply bytes into grammar matches; null when any byte is outside one. */
export function splitReplies(query: Query, bytes: string): string[] | null {
	const out: string[] = [];
	let at = 0;
	while (at < bytes.length) {
		const re = new RegExp(query.grammar.source, "y");
		re.lastIndex = at;
		const m = re.exec(bytes);
		if (!m || m[0].length === 0) return null;
		out.push(m[0]);
		at += m[0].length;
	}
	return out;
}

/** The record's outcome for one query from the fragment's hex, or `none`. */
export function outcomeOf(query: Query, hexOrNone: string): Outcome {
	if (hexOrNone === "none") return { replies: [] };
	if (!/^(?:[0-9a-f]{2})+$/.test(hexOrNone))
		throw new Error(`${query.name}: the reply is not hex`);
	const bytes = latin1(hexOrNone);
	const parts = splitReplies(query, bytes);
	if (parts === null) return { class: "unmatched", bytes: bytes.length };
	return { replies: parts.map(toHex) };
}

/** Whether a record's outcome is well formed and each reply matches the grammar. */
export function outcomeProblems(query: Query, outcome: unknown): string[] {
	if (typeof outcome !== "object" || outcome === null)
		return [`${query.name}: no outcome`];
	const o = outcome as Record<string, unknown>;
	if ("class" in o) {
		return o.class === "unmatched" &&
			Number.isInteger(o.bytes) &&
			(o.bytes as number) > 0 &&
			Object.keys(o).length === 2
			? []
			: [`${query.name}: a class outcome is not "unmatched" with a byte count`];
	}
	if (!Array.isArray(o.replies) || Object.keys(o).length !== 1)
		return [`${query.name}: no reply list`];
	const problems: string[] = [];
	for (const r of o.replies) {
		if (typeof r !== "string" || !/^(?:[0-9a-f]{2})+$/.test(r)) {
			problems.push(`${query.name}: a reply is not hex`);
			continue;
		}
		const parts = splitReplies(query, latin1(r));
		if (parts === null || parts.length !== 1)
			problems.push(`${query.name}: a reply does not match its grammar`);
	}
	return problems;
}

/**
 * The text a privacy scan of a record must read: the record, then each of its
 * replies as bytes. A record holds a reply as hex, so a scan of the record
 * alone cannot see a name inside one.
 */
export function privacyText(record: string, outcomes: unknown): string {
	const lines = [record];
	for (const o of Object.values((outcomes ?? {}) as Record<string, unknown>)) {
		const replies = (o as { replies?: unknown } | null)?.replies;
		if (!Array.isArray(replies)) continue;
		for (const r of replies)
			if (typeof r === "string" && /^(?:[0-9a-f]{2})+$/.test(r))
				lines.push(latin1(r));
	}
	return lines.join("\n");
}

/**
 * Read the fragment's `replies.txt` into one outcome per query. Fails on a
 * line of another shape, an unknown or repeated name, or a query with no line.
 */
export function readReplyLines(text: string): Record<string, Outcome> {
	const byName = new Map(QUERIES.map((q) => [q.name, q]));
	const out: Record<string, Outcome> = {};
	for (const line of text.split("\n")) {
		if (line === "") continue;
		const m = /^([a-z0-9-]+) ((?:[0-9a-f]{2})+|none)$/.exec(line);
		if (!m) throw new Error("a reply line has another shape");
		const query = byName.get(m[1] as string);
		if (!query) throw new Error(`a reply line names no query: ${m[1]}`);
		if (query.name in out) throw new Error(`${query.name} has two lines`);
		out[query.name] = outcomeOf(query, m[2] as string);
	}
	for (const q of QUERIES)
		if (!(q.name in out)) throw new Error(`${q.name} has no line`);
	return out;
}

/** Reply bytes as text: ESC as `\e`, BEL as `\a`, any other control byte as `\xNN`. */
export function showBytes(hex: string): string {
	return [...Buffer.from(hex, "hex")]
		.map((b) => {
			if (b === 0x1b) return "\\e";
			if (b === 0x07) return "\\a";
			if (b < 0x20 || b > 0x7e) return `\\x${b.toString(16).padStart(2, "0")}`;
			if (b === 0x5c) return "\\\\";
			return String.fromCharCode(b);
		})
		.join("");
}

/** The outcome as one short comparable string. */
export function outcomeKey(o: Outcome): string {
	if ("class" in o) return `<${o.class} ${o.bytes} bytes>`;
	if (o.replies.length === 0) return "<none>";
	return o.replies.map(showBytes).join(" + ");
}
