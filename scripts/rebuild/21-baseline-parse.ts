// Pure parsers for the Ghostty feature-baseline capture (`_docs/16-rebuild.md`).
// Each one reads what a built app reports (CLI listings, the compiled main
// menu, the App Intents metadata, the scripting dictionary) or a named source
// file, and returns plain items. `20-baseline-capture.ts` turns the items
// into rows; nothing here touches the file system or runs a process.

export interface Item {
	name: string;
	value: string | null;
	reachable: boolean;
	notes?: string | undefined;
}

/** One config key per entry: its default values and whether docs precede it. */
export interface ConfigKey {
	key: string;
	values: string[];
	documented: boolean;
	docs: string;
}

const CONFIG_LINE = /^([a-z0-9-]+) = ?(.*)$/;

/** `+show-config --default --docs`: comment blocks, then `key = value` lines. */
export function parseConfigDocs(text: string): ConfigKey[] {
	const keys = new Map<string, ConfigKey>();
	let docs: string[] = [];
	for (const line of text.split("\n")) {
		if (line.startsWith("#")) {
			docs.push(line.replace(/^# ?/, ""));
			continue;
		}
		const match = CONFIG_LINE.exec(line);
		if (!match) {
			if (line.trim() === "") continue;
			throw new Error(`unparsed config line: ${line.slice(0, 80)}`);
		}
		const [, key, value] = match as unknown as [string, string, string];
		const entry = keys.get(key);
		if (entry) entry.values.push(value);
		else {
			keys.set(key, {
				key,
				values: [value],
				documented: docs.some((d) => d.trim().length > 0),
				docs: docs.join("\n"),
			});
		}
		docs = [];
	}
	return [...keys.values()];
}

/** A config key `Config.zig` declares that the docs dump printed no line for. */
export interface SourceConfigKey {
	key: string;
	/** The field's default expression in source, type first. */
	default: string;
	documented: boolean;
	/** False when the field's doc comment says the key cannot be set. */
	settable: boolean;
}

const UNSETTABLE = /can't currently be set/i;

/** The `///` doc comment directly above the field that declares `key`. */
function fieldDocs(lines: string[], key: string): string[] {
	const declaration = new RegExp(
		`^(?:@"${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"|${key}):`,
	);
	const at = lines.findIndex((line) => declaration.test(line));
	if (at < 0) throw new Error(`Config.zig declares no field ${key}`);
	const docs: string[] = [];
	for (let i = at - 1; i >= 0 && /^\s*\/\/\//.test(lines[i] as string); i--) {
		docs.unshift((lines[i] as string).replace(/^\s*\/\/\/ ?/, ""));
	}
	return docs;
}

/**
 * The docs dump prints a key only when its formatter writes a line, and a
 * key whose default formats to nothing (quick-terminal-size) has no line.
 * Join the fields of `Config.zig` (`fields`: name and default, from
 * `extractConfigKeys`) with the dumped key list and return each field the
 * dump lacks, with its doc comment read from the same source.
 */
export function sourceOnlyConfigKeys(
	configZig: string,
	fields: { name: string; value: string | null }[],
	dumped: Set<string>,
): SourceConfigKey[] {
	const lines = configZig.split("\n");
	return fields
		.filter((field) => !dumped.has(field.name))
		.map((field) => {
			const docs = fieldDocs(lines, field.name);
			return {
				key: field.name,
				default: field.value ?? "",
				documented: docs.some((line) => line.trim().length > 0),
				settable: !docs.some((line) => UNSETTABLE.test(line)),
			};
		});
}

/** A plain list, one name per non-empty line (`+list-actions`, `+list-themes --plain`). */
export function parseList(text: string, strip?: RegExp): string[] {
	return text
		.split("\n")
		.map((line) => (strip ? line.replace(strip, "") : line).trim())
		.filter((line) => line.length > 0);
}

const KEYBIND_LINE = /^keybind = (.+?)=([a-z_]+(?::.*)?)$/;

/** `+list-keybinds --default --plain`: `keybind = <trigger>=<action>`. */
export function parseKeybinds(text: string): Map<string, string> {
	const out = new Map<string, string>();
	for (const line of parseList(text)) {
		const match = KEYBIND_LINE.exec(line);
		if (!match) throw new Error(`unparsed keybind line: ${line}`);
		const trigger = normalizeTrigger(match[1] as string);
		if (out.has(trigger))
			throw new Error(`duplicate default trigger ${trigger}`);
		out.set(trigger, match[2] as string);
	}
	return out;
}

const MODIFIER_ORDER = ["super", "ctrl", "alt", "shift"];
const MODIFIER_ALIASES: Record<string, string> = {
	cmd: "super",
	command: "super",
	control: "ctrl",
	opt: "alt",
	option: "alt",
};
const KEY_ALIASES: Record<string, string> = {
	",": "comma",
	"=": "equal",
	"+": "plus",
	"-": "minus",
	"`": "backquote",
	"[": "bracket_left",
	"]": "bracket_right",
	left_bracket: "bracket_left",
	right_bracket: "bracket_right",
	up: "arrow_up",
	down: "arrow_down",
	left: "arrow_left",
	right: "arrow_right",
};

/** Modifiers in one fixed order and named keys, so equal triggers compare equal. */
export function normalizeTrigger(trigger: string): string {
	const parts = trigger.split(/\+(?=.)/);
	const key = parts.pop() as string;
	const mods = parts
		.map((mod) => MODIFIER_ALIASES[mod] ?? mod)
		.sort((a, b) => MODIFIER_ORDER.indexOf(a) - MODIFIER_ORDER.indexOf(b));
	const named = KEY_ALIASES[key] ?? key;
	return [...mods, named].join("+");
}

/** A fixed YEN shortcut from the Settings registry: the trigger and YEN's action. */
export interface FixedShortcut {
	trigger: string;
	action: string;
}

const FIXED_ENTRY =
	/entries\.append\(keybind\(\s*(?:"([a-z_]+)"|(\w+)),[^)]*?isReservedFixed: true\s*\)\)/gs;
const FLAG = /\b(cmd|ctrl|option|shift): true/g;
const KEY_ARG = /key: "([^"]+)"/;
const LAYOUT_LOOP =
	/for i in 1\.\.\.10 \{[\s\S]*?"layout:\\\(i\)"[\s\S]*?isReservedFixed: true/;

/**
 * `KeybindRegistry.swift`: the reserved fixed shortcuts that YEN handles
 * before the engine sees the key. The layout loop is expanded to its ten
 * `Cmd + Option + digit` triggers and must still be present.
 */
export function parseFixedShortcuts(source: string): FixedShortcut[] {
	const out: FixedShortcut[] = [];
	for (const match of source.matchAll(FIXED_ENTRY)) {
		const body = match[0];
		const key = KEY_ARG.exec(body)?.[1];
		if (!key) throw new Error(`fixed shortcut ${match[1]} has no key`);
		const mods = [...body.matchAll(FLAG)].map((flag) => flag[1] as string);
		const action =
			match[1] ??
			new RegExp(`static let ${match[2]} = "([a-z_]+)"`).exec(source)?.[1];
		if (!action) throw new Error(`fixed shortcut ${match[2]} has no action`);
		out.push({
			trigger: normalizeTrigger([...mods, key].join("+")),
			action: `yen:${action}`,
		});
	}
	if (!LAYOUT_LOOP.test(source)) {
		throw new Error("KeybindRegistry layout shortcut loop not found");
	}
	for (const digit of [1, 2, 3, 4, 5, 6, 7, 8, 9, 0]) {
		out.push({
			trigger: normalizeTrigger(`cmd+option+${digit}`),
			action: "yen:layout",
		});
	}
	if (out.length < 11) throw new Error("too few fixed shortcuts parsed");
	return out;
}

const HIDDEN_LISTS = ["unsupportedActionKeys", "unsupportedActions"] as const;
type HiddenList = (typeof HIDDEN_LISTS)[number];

const HIDDEN_CONDITION: Record<HiddenList, string> = {
	unsupportedActionKeys: "!Self.unsupportedActionKeys.contains(actionKey)",
	unsupportedActions: "!Self.unsupportedActions.contains(action)",
};

function hiddenList(source: string, name: HiddenList): string[] {
	const block = new RegExp(
		`static let ${name}: \\[String\\] = \\[([^\\]]*)\\]`,
	).exec(source);
	if (!block) throw new Error(`${name} not found`);
	return [...(block[1] as string).matchAll(/"([^"]+)"/g)].map(
		(m) => m[1] as string,
	);
}

/**
 * Names the list that hides a palette action on macOS (`Ghostty.Command.swift`).
 * A condition or a list it does not know throws, because the capture would
 * otherwise record a hidden row as reachable.
 */
export function parseHiddenPaletteActions(
	source: string,
): (action: string) => HiddenList | undefined {
	const body = /var isSupported: Bool \{([^}]*)\}/.exec(source);
	if (!body) throw new Error("isSupported not found");
	const read = (body[1] as string).split("&&").map((part) => {
		const condition = part.trim();
		const name = HIDDEN_LISTS.find((n) => HIDDEN_CONDITION[n] === condition);
		if (!name) throw new Error(`isSupported has an unknown part: ${condition}`);
		return name;
	});
	const lists = read.map((name) => ({ name, items: hiddenList(source, name) }));
	for (const [, name] of source.matchAll(
		/static (?:let|var) (\w+)[^=\n]*=\s*(?:\w+(?:<\w+>)?\()?\[/g,
	))
		if (!read.some((known) => known === name))
			throw new Error(`isSupported does not read the list ${name}`);
	return (action) =>
		lists.find(({ name, items }) =>
			items.includes(
				name === "unsupportedActionKeys"
					? (action.split(":")[0] as string)
					: action,
			),
		)?.name;
}

const PALETTE_FIELD = /(title|description|action):"((?:[^"\\]|\\.)*)"/g;

/** A `command-palette-entry` default: its title and action. */
export function parsePaletteEntry(value: string): {
	title: string;
	action: string;
} {
	const fields: Record<string, string> = {};
	for (const match of value.matchAll(PALETTE_FIELD)) {
		fields[match[1] as string] = match[2] as string;
	}
	if (!fields.title || !fields.action) {
		throw new Error(`unparsed palette entry: ${value.slice(0, 80)}`);
	}
	return { title: fields.title, action: fields.action };
}

// ---------------------------------------------------------------- NIBArchive

interface NibValue {
	key: string;
	value: unknown;
}

interface NibObject {
	cls: string;
	values: NibValue[];
}

class NibReader {
	pos = 0;
	constructor(readonly buf: Buffer) {}
	u32(at: number): number {
		return this.buf.readUInt32LE(at);
	}
	varint(): number {
		let result = 0;
		let shift = 0;
		for (;;) {
			if (this.pos >= this.buf.length)
				throw new Error("NIB varint past the end");
			const byte = this.buf[this.pos++] as number;
			result |= (byte & 0x7f) << shift;
			shift += 7;
			if (byte & 0x80) return result;
		}
	}
	bytes(length: number): Buffer {
		const out = this.buf.subarray(this.pos, this.pos + length);
		this.pos += length;
		return out;
	}
}

function readNibValue(r: NibReader, type: number): unknown {
	const fixed: Record<number, [number, (at: number) => unknown]> = {
		0: [1, (at) => r.buf.readInt8(at)],
		1: [2, (at) => r.buf.readInt16LE(at)],
		2: [4, (at) => r.buf.readInt32LE(at)],
		3: [8, (at) => Number(r.buf.readBigInt64LE(at))],
		6: [4, (at) => r.buf.readFloatLE(at)],
		7: [8, (at) => r.buf.readDoubleLE(at)],
		10: [4, (at) => ({ ref: r.u32(at) })],
	};
	const reader = fixed[type];
	if (reader) {
		const value = reader[1](r.pos);
		r.pos += reader[0];
		return value;
	}
	if (type === 4) return true;
	if (type === 5) return false;
	if (type === 8) return r.bytes(r.varint());
	if (type === 9) return null;
	throw new Error(`unknown NIB value type ${type}`);
}

function readStrings(r: NibReader, count: number, at: number): string[] {
	r.pos = at;
	const out: string[] = [];
	for (let i = 0; i < count; i++)
		out.push(r.bytes(r.varint()).toString("utf8"));
	return out;
}

function readClassNames(r: NibReader, count: number, at: number): string[] {
	r.pos = at;
	const out: string[] = [];
	for (let i = 0; i < count; i++) {
		const length = r.varint();
		const extraInts = r.varint();
		r.pos += 4 * extraInts;
		out.push(r.bytes(length).toString("utf8").replace(/\0$/, ""));
	}
	return out;
}

/** Decode Apple's NIBArchive container into objects with their keyed values. */
export function decodeNib(buf: Buffer): NibObject[] {
	if (buf.subarray(0, 10).toString() !== "NIBArchive") {
		throw new Error("not a NIBArchive");
	}
	const r = new NibReader(buf);
	const header = [18, 22, 26, 30, 34, 38, 42, 46].map((at) => r.u32(at));
	const [
		objCount,
		objOff,
		keyCount,
		keyOff,
		valCount,
		valOff,
		clsCount,
		clsOff,
	] = header as [
		number,
		number,
		number,
		number,
		number,
		number,
		number,
		number,
	];
	const keys = readStrings(r, keyCount, keyOff);
	const classes = readClassNames(r, clsCount, clsOff);
	r.pos = valOff;
	const values: NibValue[] = [];
	for (let i = 0; i < valCount; i++) {
		const key = keys[r.varint()] as string;
		const type = r.buf[r.pos++] as number;
		values.push({ key, value: readNibValue(r, type) });
	}
	r.pos = objOff;
	const objects: NibObject[] = [];
	for (let i = 0; i < objCount; i++) {
		const cls = classes[r.varint()] as string;
		const start = r.varint();
		const count = r.varint();
		objects.push({ cls, values: values.slice(start, start + count) });
	}
	return objects;
}

function nibGet(obj: NibObject | undefined, key: string): unknown {
	return obj?.values.find((v) => v.key === key)?.value;
}

function nibRef(value: unknown): number {
	return value && typeof value === "object" && "ref" in value
		? (value as { ref: number }).ref
		: -1;
}

function nibString(objects: NibObject[], value: unknown): string {
	const bytes = nibGet(objects[nibRef(value)], "NS.bytes");
	return Buffer.isBuffer(bytes) ? bytes.toString("utf8") : "";
}

/** Every titled main-menu item as `Top > ... > Item`, with its action selector. */
export function parseMenuNib(buf: Buffer): Item[] {
	const objects = decodeNib(buf);
	const parentItem = new Map<number, number>();
	const actions = new Map<number, string>();
	objects.forEach((obj, index) => {
		if (obj.cls === "NSMenuItem") {
			const submenu = nibRef(nibGet(obj, "NSSubmenu"));
			if (submenu >= 0) parentItem.set(submenu, index);
		}
		if (obj.cls === "NSNibControlConnector") {
			const label = nibString(objects, nibGet(obj, "NSLabel"));
			const source = nibRef(nibGet(obj, "NSSource"));
			if (label && source >= 0) actions.set(source, label);
		}
	});
	const path = (index: number, depth = 0): string[] => {
		const obj = objects[index];
		const title = nibString(objects, nibGet(obj, "NSTitle"));
		const parent = parentItem.get(nibRef(nibGet(obj, "NSMenu")));
		if (parent === undefined || depth > 8) return [title];
		return [...path(parent, depth + 1), title];
	};
	const items: Item[] = [];
	objects.forEach((obj, index) => {
		if (obj.cls !== "NSMenuItem" || nibGet(obj, "NSIsSeparator") === true)
			return;
		const titles = path(index);
		if (titles.some((title) => title.trim() === "")) return;
		items.push({
			name: titles.join(" > "),
			value: actions.get(index) ?? null,
			reachable: nibGet(obj, "NSIsHidden") !== true,
		});
	});
	return items;
}

// ---------------------------------------------------------------- App Intents

interface LocalizedKey {
	key?: string;
}

interface IntentParameter {
	name: string;
	title?: LocalizedKey;
	parameterDescription?: LocalizedKey;
}

interface IntentsMetadata {
	actions: Record<
		string,
		{
			title?: LocalizedKey;
			parameters: IntentParameter[];
			openAppWhenRun?: boolean;
		}
	>;
	entities: Record<string, { properties?: { identifier: string }[] }>;
	queries: Record<string, unknown>;
	enums: { identifier: string; cases: { identifier: string }[] }[];
}

/** `Metadata.appintents/extract.actionsdata`: intents, entities, queries, enum cases. */
export function parseAppIntents(json: string): Item[] {
	const data = JSON.parse(json) as IntentsMetadata;
	const items: Item[] = [];
	for (const [id, action] of Object.entries(data.actions)) {
		const params = action.parameters
			.map(
				(p) =>
					`${p.name}: ${p.parameterDescription?.key ?? p.title?.key ?? ""}`,
			)
			.sort();
		items.push({
			name: `intent ${id}`,
			value: JSON.stringify({
				title: action.title?.key ?? null,
				parameters: params,
			}),
			reachable: true,
		});
	}
	for (const [id, entity] of Object.entries(data.entities)) {
		const props = (entity.properties ?? []).map((p) => p.identifier).sort();
		items.push({
			name: `entity ${id}`,
			value: props.join(", "),
			reachable: true,
		});
	}
	for (const id of Object.keys(data.queries)) {
		items.push({ name: `query ${id}`, value: null, reachable: true });
	}
	for (const en of data.enums) {
		for (const c of en.cases) {
			items.push({
				name: `enum ${en.identifier}.${c.identifier}`,
				value: null,
				reachable: true,
			});
		}
	}
	return items;
}

// ---------------------------------------------------------------- Scripting dictionary

const TAG = /<(\/?)([a-z][a-z-]*)([^>]*?)(\/?)>/g;

function attr(attrs: string, name: string): string | null {
	return new RegExp(`\\b${name}="([^"]*)"`).exec(attrs)?.[1] ?? null;
}

interface SdefFrame {
	tag: string;
	name: string;
	parts: string[];
}

function sdefItem(frame: SdefFrame): Item | null {
	if (
		frame.tag === "command" ||
		frame.tag === "class" ||
		frame.tag === "record-type"
	) {
		return {
			name: `${frame.tag} ${frame.name}`,
			value: frame.parts.sort().join(", "),
			reachable: true,
		};
	}
	return null;
}

function sdefPart(tag: string, attrs: string): string | null {
	const label: Record<string, string> = {
		property: "property",
		element: "element",
		"responds-to": "responds-to",
		parameter: "parameter",
		"direct-parameter": "direct",
		result: "result",
	};
	const kind = label[tag];
	if (!kind) return null;
	const name =
		attr(attrs, "name") ?? attr(attrs, "type") ?? attr(attrs, "command");
	return `${kind} ${name ?? ""}`.trim();
}

interface SdefState {
	items: Item[];
	stack: SdefFrame[];
	enumeration: string;
}

function sdefClose(state: SdefState): void {
	const frame = state.stack.pop();
	const item = frame ? sdefItem(frame) : null;
	if (item) state.items.push(item);
}

function sdefOpen(
	state: SdefState,
	tag: string,
	attrs: string,
	selfClose: boolean,
): void {
	const name = attr(attrs, "name") ?? "";
	if (tag === "enumeration") state.enumeration = name;
	if (tag === "enumerator") {
		state.items.push({
			name: `enumerator ${state.enumeration}.${name}`,
			value: null,
			reachable: true,
		});
	}
	const part = sdefPart(tag, attrs);
	const owner = state.stack[state.stack.length - 1];
	if (part && owner) owner.parts.push(part);
	if (!selfClose) state.stack.push({ tag, name, parts: [] });
}

/** The scripting dictionary: commands, classes and record types with their parts, and enumerators. */
export function parseSdef(xml: string): Item[] {
	const state: SdefState = { items: [], stack: [], enumeration: "" };
	for (const match of xml.matchAll(TAG)) {
		const [, close, tag, attrs, selfClose] = match as unknown as string[];
		if (close) sdefClose(state);
		else sdefOpen(state, tag as string, attrs as string, Boolean(selfClose));
	}
	if (state.stack.length > 0)
		throw new Error("unbalanced scripting dictionary");
	return state.items;
}

// ---------------------------------------------------------------- CLI and sources

/** `+help`: the `+action` names after "Available actions:". */
export function parseHelpActions(text: string): string[] {
	const start = text.indexOf("Available actions:");
	if (start < 0) throw new Error("+help has no action list");
	return [...text.slice(start).matchAll(/^\s+(\+[a-z-]+)\s*$/gm)].map(
		(m) => m[1] as string,
	);
}

/** `NSMenuItem(title: "...")` and `addItem(withTitle: "...")` literals in one Swift file. */
export function parseCodeMenuTitles(source: string): string[] {
	const titles = [
		...source.matchAll(/(?:NSMenuItem\(title|addItem\(withTitle): "([^"]+)"/g),
	].map((m) => m[1] as string);
	return [...new Set(titles)];
}

/**
 * Config properties of `Ghostty.Config.swift` keyed to their config key,
 * from each computed property's `let key = "<config-key>"`.
 */
export function parseConfigProperties(source: string): Map<string, string> {
	const out = new Map<string, string>();
	const pattern = /\n\s*var (\w+)\s*:[^{\n]*\{([\s\S]*?)\n {8}\}/g;
	for (const match of source.matchAll(pattern)) {
		const key = /let key = "([a-z0-9-]+)"/.exec(match[2] as string)?.[1];
		if (key) out.set(match[1] as string, key);
	}
	return out;
}

/**
 * Each `<property>.contains(.<member>)` check, as `property.member`, also
 * through a constant that holds the property (`let features = config.property`).
 */
export function parseMemberChecks(source: string): string[] {
	const constants = new Map(
		[...source.matchAll(/\blet (\w+) = [\w.]*\.(\w+)\n/g)].map((m) => [
			m[1],
			m[2],
		]),
	);
	return [...source.matchAll(/(\.?)\b(\w+)\.contains\(\.(\w+)\)/g)].flatMap(
		(m) => {
			const property = m[1] ? m[2] : constants.get(m[2]);
			return property ? [`${property}.${m[3]}`] : [];
		},
	);
}
