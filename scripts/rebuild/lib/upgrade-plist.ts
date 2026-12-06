// A deterministic XML property list writer for the upgrade fixture
// (`scripts/rebuild/62-fixture-home.ts`): dictionary keys are sorted, and each
// value carries its plist type explicitly, so a double never turns into an
// integer and the same input always gives the same bytes.

export type PlistValue =
	| { bool: boolean }
	| { string: string }
	| { real: number }
	| { integer: number }
	| { data: Uint8Array }
	| { array: PlistValue[] }
	| { dict: Record<string, PlistValue> };

function xmlEscape(text: string): string {
	return text
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;");
}

function real(value: number): string {
	if (!Number.isFinite(value)) throw new Error("plist real must be finite");
	return Number.isInteger(value) ? `${value}.0` : String(value);
}

function scalar(value: PlistValue): string | null {
	if ("bool" in value) return value.bool ? "<true/>" : "<false/>";
	if ("string" in value) return `<string>${xmlEscape(value.string)}</string>`;
	if ("real" in value) return `<real>${real(value.real)}</real>`;
	if ("integer" in value) {
		if (!Number.isInteger(value.integer)) throw new Error("plist integer");
		return `<integer>${value.integer}</integer>`;
	}
	if ("data" in value) {
		return `<data>${Buffer.from(value.data).toString("base64")}</data>`;
	}
	return null;
}

function render(value: PlistValue, depth: number): string[] {
	const pad = "\t".repeat(depth);
	const one = scalar(value);
	if (one !== null) return [`${pad}${one}`];
	if ("array" in value) {
		return [
			`${pad}<array>`,
			...value.array.flatMap((item) => render(item, depth + 1)),
			`${pad}</array>`,
		];
	}
	const dict = (value as { dict: Record<string, PlistValue> }).dict;
	const lines = [`${pad}<dict>`];
	for (const key of Object.keys(dict).sort()) {
		lines.push(`${pad}\t<key>${xmlEscape(key)}</key>`);
		lines.push(...render(dict[key] as PlistValue, depth + 1));
	}
	lines.push(`${pad}</dict>`);
	return lines;
}

export function xmlPlist(root: Record<string, PlistValue>): string {
	return [
		'<?xml version="1.0" encoding="UTF-8"?>',
		'<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
		'<plist version="1.0">',
		...render({ dict: root }, 0),
		"</plist>",
		"",
	].join("\n");
}
