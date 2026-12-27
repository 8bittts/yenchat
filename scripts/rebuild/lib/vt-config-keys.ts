// bun scripts/rebuild/lib/vt-config-keys.ts writes the generated configuration files.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ENGINE_DIR } from "../../lib/third-party-components";
import { REPO_ROOT } from "./host";

export const VALUES_FILE = "yen-vt/Sources/YenVT/ConfigurationValues.swift";
export const COMMANDS_FILE =
	"yen-vt/Sources/YenVT/ConfigurationCommandDefaults.swift";

const zig = (path: string) =>
	readFileSync(join(REPO_ROOT, ENGINE_DIR, "src", path), "utf8")
		.replace(/^\s*\/\/.*\n/gm, "")
		.replace(/^\s*\n/gm, "");

/** The settings that another type of the reader already parses. */
const OWNED: Record<string, RegExp> = {
	colors:
		/^(foreground|background|palette|cursor-color|cursor-text|selection-(fore|back)ground)$/,
	fonts: /^font-(family|style)(-bold|-italic|-bold-italic)?$/,
	features: /^font-feature$/,
	variations: /^font-variation/,
	option: /^macos-option-as-alt$/,
	bindings: /^(keybind|key-remap)$/,
	theme: /^theme$/,
};

const PRIMITIVES: Record<string, string> = {
	bool: "Bool",
	u8: "UInt8",
	u32: "UInt32",
	u64: "UInt64",
	i16: "Int16",
	f32: "Float",
	f64: "Double",
	"[]const u8": "Text",
	"[:0]const u8": "Text",
	Color: "RGBColor",
	TerminalColor: "ConfigurationColors.TerminalColor",
};

const LISTS: Record<string, string> = {
	RepeatableClipboardCodepointMap: "ClipboardCodepoints",
	RepeatableCodepointMap: "FontCodepoints",
	RepeatableCommand: "PaletteCommands",
	RepeatableLink: "Links",
	RepeatablePath: "Paths",
	RepeatableReadableIO: "Inputs",
	RepeatableStringMap: "Variables",
};

const camel = (name: string) => {
	const words = name.split(/[-_]/);
	// Swift names cannot start with a digit: "16-bit" becomes bit16.
	if (/^\d/.test(name)) words.reverse();
	return words
		.map((word, i) =>
			i === 0 || /^\d/.test(word)
				? word
				: word[0]?.toUpperCase() + word.slice(1),
		)
		.join("");
};
const RESERVED = new Set(["class", "default", "false", "true"]);
const id = (name: string) =>
	RESERVED.has(camel(name)) ? `\`${camel(name)}\`` : camel(name);
const list = (names: string[]) => names.map((name) => `"${name}"`).join(", ");

export interface Field {
	key: string;
	zig: string;
	optional: boolean;
	initial: string;
	owner: string | undefined;
	/** The names of an enum or of the switches in a packed struct. */
	names: string[];
	flags: boolean;
}

/** Every public field of the engine's Config, in the order it declares them. */
export function configFields(): Field[] {
	const source = zig("config/Config.zig");
	const start = source.search(/^language: /m);
	const end = source.search(/^_arena: /m);
	assert(start > 0 && end > start, "Config.zig fields moved");
	const body = `${source.slice(start, end)}`;
	const pattern =
		/^(?:@"([\w-]+)"|([a-z]\w*)): ([^=]+?) =\s([\s\S]+?),\n(?=@"|[a-z]|$(?![\s\S]))/gm;
	const fields = [...body.matchAll(pattern)].map((match) => {
		const [, quoted, bare, type = "", initial = ""] = match;
		const key = quoted ?? bare ?? "";
		const optional = type.startsWith("?");
		const owner = Object.keys(OWNED).find((name) => OWNED[name]?.test(key));
		const zig = type.replace(/^\?/, "");
		const bits = declared(zig) ? flags(zig).map(([name]) => name) : [];
		const names = bits.length > 0 ? bits : declared(zig) ? choices(zig) : [];
		return {
			...{ key, zig, optional, initial, owner, names },
			flags: bits.length > 0,
		};
	});
	const count = body.match(/^(@"[\w-]+"|[a-z]\w*): /gm)?.length;
	assert.equal(fields.length, count, "A Config.zig field was not read");
	return fields;
}

const FILES: Record<string, [file: string, name: string]> = {
	WindowPaddingBalance: ["renderer/size.zig", "PaddingBalance"],
	"build_config.ReleaseChannel": ["build/Config.zig", "ReleaseChannel"],
};

const declared = (type: string) =>
	type === "terminal.CursorStyle" ||
	type in FILES ||
	new RegExp(
		`^pub const ${type.replace(/\W/g, "\\$&")} = (enum|packed)`,
		"m",
	).test(zig("config/Config.zig"));

function declaration(type: string): string {
	const [file, name] = FILES[type] ?? ["config/Config.zig", type];
	const source = zig(file);
	const match = source.match(
		new RegExp(`^pub const ${name} = ([\\s\\S]+?)\\n};`, "m"),
	);
	assert(match?.[1], `${type} is not declared in ${file}`);
	return match[1];
}

function choices(type: string): string[] {
	if (type === "terminal.CursorStyle") {
		const source = zig("terminal/cursor.zig");
		const body = source.match(/Style = lib\.Enum\(.zig, &\.\{([^}]+)\}/)?.[1];
		return [...(body ?? "").matchAll(/"(\w+)"/g)].map((m) => m[1] ?? "");
	}
	const body = declaration(type);
	if (!/^enum(\(c_int\))? \{/.test(body)) return [];
	return [...body.matchAll(/^ {4}(?:@"([^"]+)"|(\w+)),$/gm)].map(
		(m) => m[1] ?? m[2] ?? "",
	);
}

function flags(type: string): [name: string, on: boolean][] {
	if (type === "terminal.CursorStyle") return [];
	const body = declaration(type);
	if (!body.startsWith("packed struct {")) return [];
	return [
		...body.matchAll(/^ {4}(?:@"([^"]+)"|(\w+)): bool = (true|false),$/gm),
	].map((m) => [m[1] ?? m[2] ?? "", m[3] === "true"]);
}

const UNITS: Record<string, number> = {
	"std.time.ns_per_s": 1e9,
	"std.time.ns_per_ms": 1e6,
};

function number(text: string): string {
	const terms = text.split(" * ").map((term) => UNITS[term] ?? Number(term));
	assert(!terms.includes(Number.NaN), `Unread number: ${text}`);
	return `${terms.reduce((a, b) => a * b)}`;
}

/** The macOS release branch of a default that depends on the build. */
function onMac(text: string): string {
	const branch =
		text.match(
			/^switch \(builtin\.target\.os\.tag\) \{[\s\S]*?\.macos => ([^,]+),/,
		) ??
		text.match(/^if \(builtin\.target\.os\.tag == \.macos\)\s+(\S+)\s+else/) ??
		text.match(
			/^if \(builtin\.target\.os\.tag == \.linux\)[\s\S]+?else\s+(\S+)$/,
		);
	if (branch?.[1]) return branch[1];
	return /^builtin\.(target\.os\.tag == \.linux|mode == \.debug)$/.test(text)
		? "false"
		: text;
}

const rgb = (text: string) => {
	const [r, g, b] = [...text.matchAll(/\.[rgb] = (\w+)/g)].map((m) => m[1]);
	assert(r && g && b, `Unread color: ${text}`);
	return `RGBColor(red: ${r}, green: ${g}, blue: ${b})`;
};

function record(type: string, text: string): string {
	if (type === "TerminalColor") return `.rgb(${rgb(text)})`;
	const values = [...text.matchAll(/\.(\w+) = ([^,}]+?)\s*[,}]/g)];
	if (type === "Duration")
		return `Duration(nanoseconds: ${number(values[0]?.[2] ?? "")})`;
	if (type === "WindowPadding")
		return `WindowPadding(${values.map((v) => `${camel(v[1] ?? "")}: ${v[2]}`).join(", ")})`;
	assert(flags(type).length > 0, `Unread default of ${type}: ${text}`);
	return `[${values
		.filter((v) => v[2] === "true")
		.map((v) => `.${camel(v[1] ?? "")}`)
		.join(", ")}]`;
}

function limit(type: string): string {
	const text = type.match(/^Limit\(usize, (.+)\)$/)?.[1] ?? "";
	return text === "std.math.maxInt(usize)"
		? "Limit()"
		: `Limit(${number(text.replaceAll("_", ""))})`;
}

const unset = (field: Field) =>
	field.flags ? ".initial" : `${swiftType(field)}()`;

function initial(field: Field): string {
	const text = onMac(field.initial.trim());
	if (text === "null") return "nil";
	if (field.zig in PRIMITIVES && !text.startsWith(".")) {
		return /^("|true$|false$)/.test(text) ? text : number(text);
	}
	if (field.zig.startsWith("Limit(")) return limit(field.zig);
	if (text === ".{}") return unset(field);
	if (text.startsWith(".{")) return record(field.zig, text);
	const name = text.match(/^\.(?:@"([^"]+)"|(\w+))$/);
	assert(name, `Unread default of ${field.key}: ${text}`);
	const value = name[1] ?? name[2] ?? "";
	if (value !== "default") return `.${camel(value)}`;
	const own = declaration(field.zig).match(/pub const default: \w+ = \.(\w+);/);
	return own?.[1] ? `.${camel(own[1])}` : unset(field);
}

function swiftType(field: Field): string {
	if (field.zig.startsWith("Limit(")) return "Limit";
	return (
		PRIMITIVES[field.zig] ?? LISTS[field.zig] ?? field.zig.replace(/^\w+\./, "")
	);
}

function typeDeclaration(field: Field): string {
	const handwritten = /^(Limit|MetricModifier|Path$|Command$)/;
	if (
		field.zig in PRIMITIVES ||
		field.zig in LISTS ||
		handwritten.test(field.zig)
	)
		return "";
	const names = choices(field.zig);
	const name = swiftType(field);
	if (names.length > 0) {
		const cases = names.map((value) =>
			id(value) === value ? `case ${value}` : `case ${id(value)} = "${value}"`,
		);
		const custom = declarationHasParser(field.zig)
			? "ConfigurationNames"
			: "ConfigurationChoice";
		return `    public enum ${name}: String, ${custom} {
${cases.map((line) => `        ${line}`).join("\n")}
    }
`;
	}
	const bits = flags(field.zig);
	if (bits.length === 0) return "";
	return `    public struct ${name}: ConfigurationFlags {
        public let rawValue: UInt32
        public init(rawValue: UInt32) { self.rawValue = rawValue }
        static let initial: Self = [${bits
					.filter(([, on]) => on)
					.map(([bit]) => `.${camel(bit)}`)
					.join(", ")}]
${bits.map(([bit], i) => `        public static let ${id(bit)} = Self(rawValue: ${2 ** i})`).join("\n")}
        static let names = [${list(bits.map(([bit]) => bit))}]
    }
`;
}

const declarationHasParser = (type: string) =>
	type !== "terminal.CursorStyle" && declaration(type).includes("fn parseCLI(");

function wrap(names: string[], indent: string): string {
	const lines: string[] = [];
	for (const name of names) {
		const last = lines.at(-1);
		if (last !== undefined && indent.length + last.length + name.length < 106)
			lines[lines.length - 1] = `${last}, ${name}`;
		else lines.push(name);
	}
	return lines.join(`,\n${indent}`);
}

export function configurationValues(): string {
	const fields = configFields();
	const own = fields.filter((field) => !field.owner);
	const types = new Map(
		own.map((field) => [field.zig, typeDeclaration(field)]),
	);
	const keys = fields.map(({ key }) =>
		id(key) === key ? key : `${id(key)} = "${key}"`,
	);
	const named = own.filter(
		(field) =>
			!field.optional && typeDeclaration(field).includes("public enum"),
	);
	return `// Generated by scripts/rebuild/lib/vt-config-keys.ts from the pinned src/config/Config.zig. Do not edit.

/// The settings the engine reads, with its macOS defaults. The colors, fonts, features, variations, bindings,
/// theme and Option key keep the types that already read them.
public struct ConfigurationValues: Sendable {
    public enum Key: String, CaseIterable, Sendable {
        case ${wrap(keys, "             ")}
    }

${own
	.map((field) => {
		const type = `${swiftType(field)}${field.optional ? "?" : ""}`;
		const value = initial(field);
		return `    public internal(set) var ${id(field.key)}: ${type}${value === "nil" ? "" : ` = ${value}`}`;
	})
	.join("\n")}

    static let defaults = Self()

    /// False means that another type of the reader owns the key.
    mutating func assign(_ token: [UInt8]?, to key: Key) throws(ConfigurationIssue) -> Bool {
        let unset = Self.defaults
        switch key {
${own
	.map(
		(field) =>
			`        case .${camel(field.key)}: try Self.set(&${id(field.key)}, token, unset.${camel(field.key)})`,
	)
	.join("\n")}
        case ${wrap(
					fields.filter((f) => f.owner).map((f) => `.${camel(f.key)}`),
					"             ",
				)}:
            return false
        }
        return true
    }

    /// The names an error message lists. The engine lists none for an optional key.
    static func choices(_ key: Key) -> [String] {
        switch key {
${named.map((field) => `        case .${camel(field.key)}: ${swiftType(field)}.names`).join("\n")}
        default: []
        }
    }
}

extension ConfigurationValues {
${[...types.values()].filter(Boolean).join("\n")}}
`;
}

const ACTION_KINDS: Record<string, string> = {
	void: "none",
	"[]const u8": "text",
	f32: "float",
	usize: "unsigned",
	isize: "signed",
	i16: "short",
	WriteScreen: "write",
	SplitResizeParameter: "resize",
};

function actionKinds(source: string): string[] {
	const start = source.indexOf("pub const Action = union(enum) {");
	const end = source.indexOf("    pub const Key = ", start);
	assert(start > 0 && end > start, "Binding.zig actions moved");
	const fields = [
		...source.slice(start, end).matchAll(/^ {4}(\w+)(?:: ([^,]+))?,$/gm),
	];
	return fields
		.filter((m) => m[2] !== "CursorKey")
		.map(([, name, type = "void"]) => {
			const kind = ACTION_KINDS[type];
			if (kind) return `        "${name}": .${kind},`;
			const body = source.match(
				new RegExp(
					`^ {4}pub const ${type} = enum \\{([\\s\\S]+?)^ {4}\\};`,
					"m",
				),
			)?.[1];
			assert(body, `Unread action type ${type}`);
			const names = [...body.matchAll(/^ {8}(\w+),/gm)].map((m) => m[1] ?? "");
			return `        "${name}": .choice([${list(names)}]),`;
		});
}

function actionText(source: string): string {
	const [, name, value] =
		source.match(/^\.(?:\{ \.(\w+) = )?([\s\S]+?)(?: \})?$/) ?? [];
	if (!name) return value ?? "";
	const parts = [...(value ?? "").matchAll(/\.(?:action|emit) = \.(\w+)/g)];
	if (parts.length === 2) return `${name}:${parts.map((p) => p[1]).join(",")}`;
	const simple = value?.replace(/^\.|^"|"$/g, "") ?? "";
	assert.match(simple, /^[^.{}]+$/, `Unread action ${source}`);
	return `${name}:${simple}${name.startsWith("write_") ? ",plain" : ""}`;
}

function commandDefaults(source: string): string[] {
	const pattern =
		/\.action = (\.\w+|\.\{ \.\w+ = (?:"[^"]+"|[.-]?\w+|\.\{[^}]+\}) \}),\s*\.title = (?:i18n\.N_\()?"([^"]+)"\)?,\s*\.description = (?:i18n\.N_\()?"([^"]+)"\)?,/g;
	const commands = [...source.matchAll(pattern)].map(
		([, action = "", title = "", description = ""]) => ({
			action: actionText(action),
			title,
			description,
		}),
	);
	const declared = source.match(/\.title = (i18n\.N_\()?"/g)?.length;
	assert.equal(commands.length, declared, "A default command was not read");
	const order = (text: string) => text.toLowerCase();
	return commands
		.sort((a, b) => (order(a.title) < order(b.title) ? -1 : 1))
		.map(
			(c) =>
				`        .init(title: "${c.title}",\n              description: "${c.description}",\n              action: "${c.action}"),`,
		);
}

export function configurationCommands(): string {
	return `// Generated by scripts/rebuild/lib/vt-config-keys.ts from the pinned src/input. Do not edit.

extension ConfigurationValues.PaletteCommand {
    static let parameters: [String: Parameter] = [
${actionKinds(zig("input/Binding.zig")).join("\n")}
    ]

    static let defaults: [Self] = [
${commandDefaults(zig("input/command.zig")).join("\n")}
    ]
}
`;
}

if (import.meta.main) {
	writeFileSync(join(REPO_ROOT, VALUES_FILE), configurationValues());
	writeFileSync(join(REPO_ROOT, COMMANDS_FILE), configurationCommands());
}
