// The synthetic byte streams of the VT core replay (`_docs/16-rebuild.md` →
// VT core replay). Each stream is a list of operations on one terminal: bytes
// to write, a resize, or the Kitty image storage limit. `covers` names the plan
// words of `_docs/todos.md` → Direct `libghostty-vt` backend the stream exercises. The seven streams
// of the zmx replay (`lib/zmx-replay.ts`) are included as `zmx-<name>`.
// No stream holds a path, a name or a time.

import { STREAMS as ZMX_STREAMS } from "./zmx-replay";

export type Op =
	| { write: Uint8Array }
	| { resize: [number, number] }
	| { storageLimit: number };

export interface ReplayStream {
	name: string;
	covers: string[];
	cols: number;
	rows: number;
	ops: Op[];
}

const E = "\x1b";
const CSI = `${E}[`;
const OSC = `${E}]`;
const ST = `${E}\\`;
const BEL = "\x07";
const enc = (s: string) => new TextEncoder().encode(s);
const w = (s: string): Op => ({ write: enc(s) });
const numbered = (n: number, width = 0) =>
	Array.from(
		{ length: n },
		(_, i) => `line ${String(i + 1).padStart(2, "0")}${"-".repeat(width)}`,
	).join("\r\n");

/** A 1x1 RGB image as base64: three bytes, four characters. */
const PIXEL = "AAAA";

/** One kitty drag-and-drop command (OSC 72): metadata, an optional payload, a terminator. */
const dnd = (meta: string, payload?: string, end = ST) =>
	`${OSC}72;${meta}${payload === undefined ? "" : `;${payload}`}${end}`;

const REFLOW_COLS = 200;

/**
 * The shape of upstream's test "PageList resize reflow moves a joined row
 * that outgrew its source page", written as bytes at 200 columns. Blank
 * lines first, so that the first page's last row is the grapheme row below;
 * the count depends on how many 200-column rows a standard page holds, the
 * same in both cores. Then rows of cells that each open a new OSC 8 link
 * until the page's link set cannot grow. Then a full row of 80 cells of one
 * letter and 16 combining marks and 5 ZWJ family emoji (grapheme clustering
 * on), which wraps onto the next page's first row: the same clusters, then
 * a cell with a new link. Widening to 400 columns joins the two rows.
 */
function reflowAcrossPages(): string {
	const blankLines = 217;
	const links = 4000;
	let s = `${CSI}?2027h${"\r\n".repeat(blankLines)}`;
	for (let n = 0; n < links; ) {
		let row = "";
		for (let x = 0; x < REFLOW_COLS && n < links; x++, n++)
			row += `${OSC}8;;u${ST}A`;
		s += `${row}${OSC}8;;${ST}\r\n`;
	}
	const clusters =
		`a${"\u0301".repeat(16)}`.repeat(80) +
		"\u{1F468}\u200D\u{1F469}\u200D\u{1F467}".repeat(5);
	s += `${clusters}${"c".repeat(REFLOW_COLS - 80 - 2 * 5)}`;
	return `${s}${clusters}${OSC}8;;v${ST}b${OSC}8;;${ST}`;
}

const OWN: ReplayStream[] = [
	{
		name: "alternate-screen",
		covers: ["alternate screen", "cursor movement and save and restore"],
		cols: 20,
		rows: 6,
		ops: [
			w(`primary one\r\nprimary two${CSI}?1049h${CSI}2J${CSI}Halt text\r\n`),
			w(`${CSI}3;4Hplaced${CSI}?1049l after`),
			w(
				`\r\n${CSI}?47halt 47${CSI}?47l${CSI}?1047h${CSI}2Jalt 1047${CSI}?1047l`,
			),
		],
	},
	{
		name: "reflow",
		covers: ["reflow on resize"],
		cols: 20,
		rows: 6,
		ops: [
			w(
				`${"A".repeat(45)}\r\nshort\r\n${"B".repeat(19)}C\r\n${"中".repeat(12)}\r\n`,
			),
			{ resize: [10, 6] },
			w("narrow"),
			{ resize: [33, 7] },
			w("\r\nwide again"),
		],
	},
	{
		name: "cursor",
		covers: ["cursor movement and save and restore"],
		cols: 20,
		rows: 6,
		ops: [
			w(`${CSI}3;5HX${CSI}2AU${CSI}4BD${CSI}3CF${CSI}6DB`),
			w(`${CSI}10GG${CSI}2dV${E}7${CSI}1;1Hsaved${E}8R`),
			w(
				`${CSI}s${CSI}6;18Hend${CSI}uS${CSI}?6h${CSI}2;4r${CSI}1;1Ho${CSI}?6l${CSI}r`,
			),
			w(`${CSI}5;1H${CSI}2Enext${CSI}FprevÉ`),
		],
	},
	{
		name: "scroll-region",
		covers: ["scroll regions"],
		cols: 20,
		rows: 6,
		ops: [
			w(`${numbered(6)}${CSI}2;4r${CSI}4;1H\nin region\n\n`),
			w(`${CSI}2;1H${E}M${E}Mreverse${CSI}2S${CSI}1T`),
			w(`${CSI}r${CSI}6;1H\n\nbelow`),
			w(`${CSI}?69h${CSI}3;15s${CSI}1;1H${CSI}2L${CSI}M${CSI}?69l${CSI}s`),
		],
	},
	{
		name: "sgr-colors",
		covers: ["SGR colors (16, 256, direct)"],
		cols: 30,
		rows: 6,
		ops: [
			w(`${CSI}31mred${CSI}42mgreen-bg${CSI}91mbright${CSI}0m\r\n`),
			w(`${CSI}38;5;208mi208${CSI}48;5;17mbg17${CSI}0m${CSI}38;2;10;20;30mrgb`),
			w(`${CSI}48:2::200:100:50mcolon${CSI}0m\r\n`),
			w(
				`${CSI}1mb${CSI}2mf${CSI}3mi${CSI}4mu${CSI}4:3mc${CSI}21md${CSI}5mk${CSI}7mr${CSI}8mh${CSI}9ms${CSI}53mo${CSI}0m\r\n`,
			),
			w(`${CSI}58;5;9m${CSI}4mul${CSI}58;2;1;2;3mrgb${CSI}59mnone${CSI}0m`),
			w(
				`${CSI}44m${CSI}K${CSI}0m\r\n${CSI}30;47m${CSI}39;49mreset${CSI}38;5;300mbad${CSI}m`,
			),
		],
	},
	{
		name: "wide-combining",
		covers: ["wide and combining characters"],
		cols: 20,
		rows: 6,
		ops: [
			w("中文字符 テスト\r\n"),
			w("é ạ̈ ño\r\n"),
			w(`${"x".repeat(19)}中\r\n`),
			w("한국어 ﾊﾝｶｸ　全角\r\n"),
			w(`${CSI}1;2H中${CSI}1;1Hz`),
		],
	},
	{
		name: "emoji",
		covers: ["emoji with variation selectors and ZWJ"],
		cols: 20,
		rows: 6,
		ops: [
			w("❤️ ❤︎ ☺\r\n"),
			w("\u{1F468}‍\u{1F469}‍\u{1F467} \u{1F44D}\u{1F3FD}\r\n"),
			w("\u{1F1EF}\u{1F1F5} \u{1F3F3}️‍\u{1F308}\r\n"),
			w(`${CSI}?2027h❤️|\u{1F468}‍\u{1F469}|${CSI}?2027l\r\n`),
			w("#️⃣ 1⃣"),
		],
	},
	{
		name: "tabs",
		covers: ["tabs"],
		cols: 30,
		rows: 6,
		ops: [
			w("a\tb\tc\tend\r\n"),
			w(`${CSI}3g${CSI}1;5H${E}H${CSI}1;12H${E}H\r\n\tx\ty\tz\r\n`),
			w(`${CSI}2Ip${CSI}Zq${CSI}0g\tr${CSI}?5W\ts`),
		],
	},
	{
		name: "erase-insert",
		covers: ["erase and insert operations"],
		cols: 20,
		rows: 6,
		ops: [
			w(`${numbered(6, 10)}`),
			w(`${CSI}1;5H${CSI}K${CSI}2;5H${CSI}1K${CSI}3;1H${CSI}2K`),
			w(`${CSI}4;3H${CSI}3X${CSI}4;1H${CSI}2@ins${CSI}5;2H${CSI}3P`),
			w(`${CSI}2;1H${CSI}L${CSI}5;1H${CSI}M${CSI}4h${CSI}6;1HIRM${CSI}4l`),
			w(`${CSI}3;10H${CSI}J${CSI}1;10H${CSI}1J${CSI}5;5H${E}#8`),
			w(`${CSI}6;1H${CSI}1"q${CSI}?K${CSI}0"qpq${CSI}5;1H${CSI}?2K`),
		],
	},
	{
		name: "clear-at-prompt",
		covers: ["erase and insert operations"],
		cols: 20,
		rows: 6,
		ops: [
			w(`${numbered(8)}\r\n`),
			w(`${OSC}133;A${BEL}$ ${OSC}133;B${BEL}clear\r\n${OSC}133;C${BEL}`),
			w(`${CSI}3J${CSI}H${CSI}2J`),
			w(`${OSC}133;D;0${BEL}${OSC}133;A${BEL}$ `),
		],
	},
	{
		name: "clear-without-command",
		covers: ["erase and insert operations"],
		cols: 20,
		rows: 6,
		ops: [
			w(`${numbered(8)}\r\n`),
			w(`${OSC}133;A${BEL}$ ${OSC}133;B${BEL}`),
			w(`${CSI}H${CSI}2J`),
		],
	},
	{
		name: "prompt-wide-wrap",
		covers: ["wide and combining characters"],
		cols: 10,
		rows: 6,
		ops: [
			w(`${OSC}133;A${BEL}$ ${OSC}133;B${BEL}`),
			w("abcdefg中文\r\n"),
			w(`${OSC}133;C${BEL}output${OSC}133;D;0${BEL}`),
		],
	},
	{
		name: "osc8-links",
		covers: ["OSC 8 links"],
		cols: 30,
		rows: 6,
		ops: [
			w(`${OSC}8;;https://example.com/a${ST}first${OSC}8;;${ST} plain\r\n`),
			w(`${OSC}8;id=x;https://example.com/b${BEL}two${OSC}8;;${BEL}`),
			w(` ${OSC}8;id=x;https://example.com/b${BEL}same${OSC}8;;${BEL}\r\n`),
			w(`${OSC}8;;file:///tmp/f${ST}${"L".repeat(35)}${OSC}8;;${ST}`),
		],
	},
	{
		name: "osc-title",
		covers: ["OSC title"],
		cols: 20,
		rows: 6,
		ops: [
			w(`${OSC}0;first${BEL}${OSC}2;second${ST}${OSC}1;icon${BEL}`),
			w(`${CSI}22;0t${OSC}2;pushed${BEL}${CSI}23;0t`),
			w(`${OSC}2;é ü ${"\u{1F600}"}${BEL}${OSC}7;file://host/some/dir${BEL}`),
			w(`${OSC}2;${"t".repeat(40)}${BEL}${CSI}21t`),
		],
	},
	{
		name: "paste-mouse-modes",
		covers: ["bracketed paste and mouse mode sets", "DECRQM queries"],
		cols: 20,
		rows: 6,
		ops: [
			w(`${CSI}?2004h${CSI}?1000h${CSI}?1002h${CSI}?1006h${CSI}?1004h`),
			w(
				`${CSI}?2004$p${CSI}?1000$p${CSI}?1002$p${CSI}?1003$p${CSI}?1006$p${CSI}?1004$p`,
			),
			w(`${CSI}?1003h${CSI}?1015h${CSI}?1016h${CSI}?1000l${CSI}?2004l`),
			w(`${CSI}?2004$p${CSI}?1003$p${CSI}?1016$p`),
		],
	},
	{
		name: "device-queries",
		covers: ["device-attribute, XTVERSION, DSR and DECRQM queries"],
		cols: 20,
		rows: 6,
		ops: [
			w(`${CSI}c${CSI}0c${CSI}>c${CSI}=c`),
			w(`${CSI}>q${CSI}>0q`),
			w(`ab${CSI}5n${CSI}6n${CSI}?6n${CSI}?15n${CSI}?996n`),
			w(`${CSI}14t${CSI}16t${CSI}18t${CSI}19t\x05`),
			w(`${E}P$qm${ST}${E}P$qr${ST}${E}P$q"q${ST}${E}P$q q${ST}`),
			w(`${E}P+q544e${ST}${E}P+q636f6c6f7273${ST}`),
		],
	},
	{
		name: "mode-queries",
		covers: ["device-attribute, XTVERSION, DSR and DECRQM queries"],
		cols: 20,
		rows: 6,
		ops: [
			w(
				`${CSI}?1$p${CSI}?6$p${CSI}?7$p${CSI}?25$p${CSI}?1049$p${CSI}4$p${CSI}20$p`,
			),
			w(
				`${CSI}?2026$p${CSI}?2027$p${CSI}?2031$p${CSI}?2048$p${CSI}?9999$p${CSI}12$p`,
			),
			w(`${CSI}?7l${CSI}?7$p${CSI}?25l${CSI}?25$p${CSI}4h${CSI}4$p`),
		],
	},
	{
		name: "color-queries",
		covers: ["OSC title", "SGR colors (16, 256, direct)"],
		cols: 20,
		rows: 6,
		ops: [
			w(`${OSC}10;?${BEL}${OSC}11;?${ST}${OSC}12;?${BEL}${OSC}4;1;?${BEL}`),
			w(
				`${OSC}4;1;#102030${BEL}${OSC}4;1;?${BEL}${OSC}10;rgb:ff/00/00${BEL}${OSC}10;?${BEL}`,
			),
			w(
				`${OSC}11;#000010${ST}${OSC}104;1${BEL}${OSC}110${BEL}${OSC}4;1;?${BEL}${OSC}10;?${BEL}`,
			),
			w(`${CSI}?996n${CSI}?2031h${CSI}?2031$p`),
		],
	},
	{
		name: "synchronized-output",
		covers: ["synchronized output mode"],
		cols: 20,
		rows: 6,
		ops: [
			w(`${CSI}?2026h${CSI}2J${CSI}Hframe one${CSI}?2026$p`),
			w(`${CSI}?2026l${CSI}?2026$p${CSI}?2026h${CSI}Hframe two`),
			{ resize: [20, 6] },
			w(`${CSI}?2026$p${CSI}?2026h`),
			w(`${E}c${CSI}?2026$p`),
		],
	},
	{
		name: "kitty-keyboard",
		covers: ["Kitty graphics and keyboard-protocol queries"],
		cols: 20,
		rows: 6,
		ops: [
			w(`${CSI}?u${CSI}>1u${CSI}?u${CSI}>5u${CSI}?u`),
			w(`${CSI}=3;1u${CSI}?u${CSI}=8;2u${CSI}?u${CSI}=1;3u${CSI}?u`),
			w(`${CSI}<u${CSI}?u${CSI}<5u${CSI}?u`),
			w(`${CSI}?1049h${CSI}>2u${CSI}?u${CSI}?1049l${CSI}?u`),
		],
	},
	{
		name: "kitty-graphics",
		covers: ["Kitty graphics and keyboard-protocol queries"],
		cols: 20,
		rows: 6,
		ops: [
			w(`${E}_Ga=q,i=31,s=1,v=1,f=24;${PIXEL}${ST}`),
			w(`${E}_Ga=T,i=2,f=24,s=1,v=1,c=2,r=1;${PIXEL}${ST}after`),
			w(`\r\n${E}_Ga=t,i=3,f=24,s=2,v=1,m=1;AAAA${ST}${E}_Gm=0;AAAA${ST}`),
			w(`${E}_Ga=p,i=3,p=7,c=1,r=1${ST}${E}_Ga=d,d=i,i=2${ST}`),
			w(`${E}_Ga=q,i=4,s=1,v=1,f=99;${PIXEL}${ST}${E}_Ga=p,i=99${ST}`),
		],
	},
	{
		name: "kitty-storage-limit",
		covers: ["Kitty graphics and keyboard-protocol queries"],
		cols: 20,
		rows: 6,
		ops: [
			{ storageLimit: 8 },
			w(`${E}_Ga=t,f=24,s=1,v=3,i=1,m=1;${PIXEL}${ST}`),
			w(`${E}_Gm=1;${PIXEL}${ST}`),
			w(`${E}_Gm=1;${PIXEL}${ST}`),
			w(`${E}_Gm=0;${PIXEL}${ST}`),
			w(`${E}_Ga=t,f=24,s=4,v=1,i=5;${PIXEL}${PIXEL}${PIXEL}${PIXEL}${ST}`),
		],
	},
	{
		name: "kitty-first-chunk-limit",
		covers: ["Kitty graphics and keyboard-protocol queries"],
		cols: 20,
		rows: 6,
		ops: [
			{ storageLimit: 8 },
			w(`${E}_Ga=t,f=24,s=4,v=1,i=7,m=1;${PIXEL}${PIXEL}${PIXEL}${PIXEL}${ST}`),
			w(`${E}_Gm=0;${ST}`),
			w(`${E}_Ga=t,f=24,s=1,v=1,i=8;${PIXEL}${ST}`),
		],
	},
	{
		name: "charsets",
		covers: ["erase and insert operations"],
		cols: 20,
		rows: 6,
		ops: [
			w(`${E}(0lqqk${E}(B ${E})0\x0elqk\x0f ab\r\n`),
			w(`${E}(A#${E}(B# ${E}*0${E}n\`a${E}(B`),
			w(`\r\n${CSI}2;3HREP${CSI}3b${E}#6`),
		],
	},
	{
		name: "malformed",
		covers: ["varying chunk boundaries"],
		cols: 20,
		rows: 6,
		ops: [
			{ write: Uint8Array.from([0x61, 0xff, 0x62, 0xc3, 0x63, 0xe4, 0xb8]) },
			{ write: Uint8Array.from([0x64, 0xf0, 0x9f, 0x98, 0x0d, 0x0a]) },
			w(
				`${CSI}31${"\x18"}x${CSI}1;2${"\x1a"}y${OSC}2;cut${"\x18"}z${E}${E}[0mw`,
			),
			w(
				`${CSI}${"9".repeat(40)}m${CSI}1;2;3;4;5;6;7;8;9;10;11;12;13;14;15;16;17;18;19;20;21;22;23;24;25;26;27;28;29;30;31;32;33;34;35;36mq`,
			),
			{
				write: Uint8Array.from([
					0x9b, 0x33, 0x31, 0x6d, 0x72, 0x9d, 0x32, 0x3b, 0x63, 0x31, 0x07,
				]),
			},
			w(`${E}P1;2|junk${ST}${E}X sos ${ST}${E}^pm${ST}end`),
		],
	},
	{
		name: "semantic-prompt",
		covers: ["cursor movement and save and restore"],
		cols: 20,
		rows: 6,
		ops: [
			w(
				`${OSC}133;A;aid=1${ST}$ ${OSC}133;B${ST}ls\r\n${OSC}133;C${ST}out\r\n`,
			),
			w(
				`${OSC}133;D;1${ST}${OSC}133;A${ST}> ${OSC}133;P;k=c${ST}more${OSC}133;B${ST}`,
			),
			w(
				`${OSC}9;4;1;50${ST}${OSC}777;notify;Title;Body${ST}${OSC}9;hello${ST}`,
			),
			w(`${OSC}52;c;aGVsbG8=${ST}${OSC}52;c;?${ST}\x07`),
		],
	},
	{
		name: "reset",
		covers: ["cursor movement and save and restore"],
		cols: 20,
		rows: 6,
		ops: [
			w(`${CSI}?2004h${CSI}31mred${CSI}3;3r${CSI}?6h${CSI}?25l${OSC}2;t${BEL}`),
			w(`${CSI}!p${CSI}?2004$p${CSI}?6$p${CSI}?25$p after`),
			w(`${E}c${CSI}?2004$p${CSI}?25$p again`),
		],
	},
	{
		name: "in-band-resize",
		covers: [
			"reflow on resize",
			"device-attribute, XTVERSION, DSR and DECRQM queries",
		],
		cols: 20,
		rows: 6,
		ops: [
			w(`${CSI}?2048h${CSI}?2048$p`),
			{ resize: [24, 8] },
			w(`${CSI}?1049h${CSI}2Jalt`),
			{ resize: [12, 4] },
			w(`${CSI}?1049l${CSI}?2048l`),
			{ resize: [20, 6] },
		],
	},
	{
		name: "reflow-grapheme-pages",
		covers: [
			"reflow on resize",
			"wide and combining characters",
			"emoji with variation selectors and ZWJ",
			"OSC 8 links",
			"VTC-9f5ca91112c9: widening joins a grapheme-heavy row of one page with its continuation on the next, and the next cell's new link does not fit, so reflow moves the joined row to a new page; released 1.0.2 sizes that page from the source page and panics (unexpected copy row failure), and the pin keeps every cluster and the link of the cell after them, the assertion of the upstream test",
		],
		cols: REFLOW_COLS,
		rows: 10,
		ops: [w(reflowAcrossPages()), { resize: [2 * REFLOW_COLS, 10] }],
	},
	{
		name: "kitty-drag-source",
		covers: [
			"VTC-c83edf15b4db: an OSC 72 offer before and after enabling drags, pre-sent unpadded data, a drag start and two queries; neither core's C API installs a drop or drag effect, so both stream handlers return before the drag-source code and the stream cannot show the change",
		],
		cols: 20,
		rows: 6,
		ops: [
			w(`before ${dnd("t=o:o=1", "text/plain")}${dnd("t=o:x=1")}`),
			w(dnd("t=o:o=3", "text/plain text/uri-list")),
			w(`${dnd("t=p:x=0", "aGk")}${dnd("t=P:x=-1")}`),
			w(`${dnd("t=q")}${dnd("t=q:i=31", undefined, BEL)} after`),
		],
	},
	// The comparison reads the state a stream leaves. These two leave set what
	// the other streams set and reset again.
	{
		name: "final-state",
		covers: [
			"cursor movement and save and restore",
			"SGR colors (16, 256, direct)",
			"erase and insert operations",
			"Kitty graphics and keyboard-protocol queries",
		],
		cols: 20,
		rows: 6,
		ops: [
			w(
				`${OSC}4;1;rgb:12/34/56${ST}${OSC}10;rgb:aa/bb/cc${ST}${OSC}11;rgb:01/02/03${BEL}${OSC}12;rgb:fe/dc/ba${ST}`,
			),
			// A protected cell survives a selective erase of its line.
			w(`open ${CSI}1"qkept${CSI}0"q gone${CSI}?2K\r\n`),
			w(`${CSI}>5u${CSI}1;3;38;5;208;48;2;1;2;3m`),
			// A full line leaves the wrap pending, and the stream ends inside a CSI.
			w(`${"x".repeat(20)}${CSI}3`),
		],
	},
	{
		name: "modes-left-set",
		covers: ["bracketed paste and mouse mode sets", "alternate screen"],
		cols: 20,
		rows: 6,
		ops: [
			w("before\r\n"),
			// Every mode the driver reads, set away from its default.
			w(
				`${CSI}4h${CSI}20h${CSI}?1h${CSI}?5h${CSI}?6h${CSI}?7l${CSI}?9h${CSI}?12h`,
			),
			w(`${CSI}?25l${CSI}?45h${CSI}?66h${CSI}?69h${CSI}?1000h${CSI}?1002h`),
			w(`${CSI}?1003h${CSI}?1004h${CSI}?1005h${CSI}?1006h${CSI}?1007l`),
			w(`${CSI}?1015h${CSI}?1016h${CSI}?1035l${CSI}?1036l${CSI}?1039h`),
			w(`${CSI}?2004h${CSI}?2027h${CSI}?2031h${CSI}?2048h${CSI}?1048h`),
			w(`${CSI}?47h${CSI}?1047h${CSI}?1049h${CSI}?40h${CSI}?3h${CSI}?2026h`),
			w("after"),
		],
	},
];

function zmxStream(s: (typeof ZMX_STREAMS)[number]): ReplayStream {
	const [cols, rows] = s.first.split("x").map(Number) as [number, number];
	const ops: Op[] = [{ write: s.bytes }];
	if (s.second !== s.first) {
		const [c2, r2] = s.second.split("x").map(Number) as [number, number];
		ops.push({ resize: [c2, r2] });
	}
	return {
		name: `zmx-${s.name}`,
		covers: ["the seven streams of 69"],
		cols,
		rows,
		ops,
	};
}

export const STREAMS: ReplayStream[] = [...OWN, ...ZMX_STREAMS.map(zmxStream)];

/** The bytes of every write of a stream, in order. */
export function streamBytes(s: ReplayStream): Uint8Array {
	const parts = s.ops.flatMap((op) => ("write" in op ? [op.write] : []));
	const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
	let at = 0;
	for (const p of parts) {
		out.set(p, at);
		at += p.length;
	}
	return out;
}

/** A digest input that names every operation, so any edit changes it. */
export function streamDescriptor(s: ReplayStream): string {
	const ops = s.ops.map((op) => {
		if ("write" in op) return `W${Buffer.from(op.write).toString("hex")}`;
		if ("resize" in op) return `R${op.resize[0]}x${op.resize[1]}`;
		return `L${op.storageLimit}`;
	});
	return `${s.name}|${s.cols}x${s.rows}|${ops.join("|")}`;
}
