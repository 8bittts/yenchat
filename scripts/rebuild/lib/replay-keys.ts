// The library-level key matrix of the VT core replay (`_docs/16-rebuild.md` →
// VT core replay): key events a macOS host would hand the key encoder, and the
// encoder settings they run under. The bytes each core's encoder writes are
// compared, and flipping option-as-alt must change the bytes of an
// Option-modified key. Layout translation, dead keys and IME composition
// happen in the host before the encoder, so they are not part of this matrix.

import { readFileSync } from "node:fs";
import { join } from "node:path";

export const MODS = { shift: 1, ctrl: 2, alt: 4, super: 8, altRight: 1 << 8 };
export const ACTION = { release: 0, press: 1, repeat: 2 };

export interface KeyEvent {
	name: string;
	key: string;
	mods: number;
	consumed: number;
	unshifted: number;
	action: number;
	text: string;
}

const press = (
	name: string,
	key: string,
	mods: number,
	text: string,
	unshifted: string,
	consumed = 0,
): KeyEvent => ({
	name,
	key,
	mods,
	consumed,
	unshifted: unshifted ? (unshifted.codePointAt(0) as number) : 0,
	action: ACTION.press,
	text,
});

export const EVENTS: KeyEvent[] = [
	press("a", "A", 0, "a", "a"),
	press("shift-a", "A", MODS.shift, "A", "a", MODS.shift),
	press("ctrl-c", "C", MODS.ctrl, "", "c"),
	press("option-b-left", "B", MODS.alt, "∫", "b", MODS.alt),
	press("option-b-right", "B", MODS.alt | MODS.altRight, "∫", "b", MODS.alt),
	press(
		"option-shift-1",
		"DIGIT_1",
		MODS.alt | MODS.shift,
		"⁄",
		"1",
		MODS.alt | MODS.shift,
	),
	press("alt-b-left", "B", MODS.alt, "b", "b"),
	press(
		"alt-shift-1-left",
		"DIGIT_1",
		MODS.alt | MODS.shift,
		"!",
		"1",
		MODS.shift,
	),
	press("cmd-a", "A", MODS.super, "", "a"),
	press("enter", "ENTER", 0, "\r", ""),
	press("tab", "TAB", 0, "\t", ""),
	press("shift-tab", "TAB", MODS.shift, "", ""),
	press("backspace", "BACKSPACE", 0, "\x7f", ""),
	press("escape", "ESCAPE", 0, "\x1b", ""),
	press("up", "ARROW_UP", 0, "", ""),
	press("ctrl-shift-left", "ARROW_LEFT", MODS.ctrl | MODS.shift, "", ""),
	press("f1", "F1", 0, "", ""),
	press("f5", "F5", 0, "", ""),
	press("home", "HOME", 0, "", ""),
	press("page-up", "PAGE_UP", 0, "", ""),
	press("delete", "DELETE", 0, "", ""),
	press("space", "SPACE", 0, " ", " "),
	press("ctrl-space", "SPACE", MODS.ctrl, "", " "),
	press("numpad-1", "NUMPAD_1", 0, "1", "1"),
	press("numpad-enter", "NUMPAD_ENTER", 0, "\r", ""),
	press("intl-yen", "INTL_YEN", 0, "¥", "¥"),
	{ ...press("a-release", "A", 0, "", "a"), action: ACTION.release },
	{ ...press("a-repeat", "A", 0, "a", "a"), action: ACTION.repeat },
];

export interface EncoderConfig {
	name: string;
	optionAsAlt: number;
	kittyFlags: number;
	cursorApplication: number;
	altEscPrefix: number;
}

/** option-as-alt false, true, left, right; Kitty flags off, disambiguate, all; cursor keys normal and application. */
export const CONFIGS: EncoderConfig[] = [0, 1, 2, 3].flatMap((alt) =>
	[0, 1, 31].flatMap((kitty) =>
		[0, 1].map((cursor) => ({
			name: `alt${alt}-kitty${kitty}-cursor${cursor}`,
			optionAsAlt: alt,
			kittyFlags: kitty,
			cursorApplication: cursor,
			altEscPrefix: 1,
		})),
	),
);

/** The numeric value of each GHOSTTY_KEY_* name, read from a header folder. */
export function keyValues(headers: string): Map<string, number> {
	const text = readFileSync(join(headers, "ghostty/vt/key/event.h"), "utf8");
	const out = new Map<string, number>();
	for (const m of text.matchAll(/GHOSTTY_KEY_([A-Z0-9_]+) = (\d+)/g))
		out.set(m[1] as string, Number(m[2]));
	return out;
}

/** The driver's keys file: "YRK1", the events, then the configs. */
export function encodeKeys(
	values: Map<string, number>,
	events: KeyEvent[],
	configs: EncoderConfig[],
): Uint8Array {
	const out: number[] = [0x59, 0x52, 0x4b, 0x31];
	const u = (v: number, width: number) => {
		for (let i = 0; i < width; i++) out.push((v >>> (8 * i)) & 0xff);
	};
	u(events.length, 4);
	for (const e of events) {
		const key = values.get(e.key);
		if (key === undefined)
			throw new Error(`the header has no GHOSTTY_KEY_${e.key}`);
		const text = new TextEncoder().encode(e.text);
		u(key, 4);
		u(e.mods, 2);
		u(e.consumed, 2);
		u(e.unshifted, 4);
		u(e.action, 1);
		u(text.length, 1);
		out.push(...text);
	}
	u(configs.length, 4);
	for (const c of configs)
		out.push(c.optionAsAlt, c.kittyFlags, c.cursorApplication, c.altEscPrefix);
	return Uint8Array.from(out);
}

export type KeyTable = string[][];

/**
 * The option-as-alt negative control: legacy-encoding config pairs that differ
 * only in option-as-alt (false against true), and the left-Alt events whose
 * text the host left untranslated ("alt-*"). Flipping the setting must change
 * the bytes of every such cell (no prefix against an ESC prefix).
 */
export function optionFlipChanges(table: KeyTable): {
	pairs: number;
	changed: number;
	unchanged: string[];
} {
	const events = EVENTS.map((e, i) => [e, i] as const).filter(
		([e]) => e.name.startsWith("alt-") && (e.mods & MODS.altRight) === 0,
	);
	let pairs = 0;
	let changed = 0;
	const unchanged: string[] = [];
	CONFIGS.forEach((c, ci) => {
		if (c.optionAsAlt !== 0 || c.kittyFlags !== 0) return;
		const flipped = CONFIGS.findIndex(
			(d) =>
				d.optionAsAlt === 1 &&
				d.kittyFlags === c.kittyFlags &&
				d.cursorApplication === c.cursorApplication,
		);
		pairs++;
		for (const [e, ei] of events) {
			if (table[ci]?.[ei] !== table[flipped]?.[ei]) changed++;
			else unchanged.push(`${c.name}|${e.name}`);
		}
	});
	return { pairs, changed, unchanged };
}
