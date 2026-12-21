import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

// The 2.000 removals left Settings with sections and copy that served the
// removed rows. These contracts read the overlay sources: no section of the
// Appearance, General, Notifications or Dictation pane holds a single row
// unless that row stands alone by design, no hint names a section that is
// gone, the 2 rows that open System Settings use one button title, and the
// preview's sample command exists. Nothing here compiles, so the structure is
// read from the source; ServiceNotificationPayloadTests proves the title.

const repoRoot = process.cwd();
const macos = "yen-terminal/overlays/macos";
const settings = `${macos}/Sources/Features/Settings`;

function read(rel: string): string {
	return readFileSync(join(repoRoot, rel), "utf8");
}

/** The index just past the string literal that opens at `start`. */
function skipString(text: string, start: number): number {
	let i = start + 1;
	while (i < text.length) {
		const c = text[i];
		if (c === "\\" && text[i + 1] === "(") {
			i = skipBalanced(text, i + 1);
			continue;
		}
		if (c === "\\") {
			i += 2;
			continue;
		}
		if (c === '"') return i + 1;
		i++;
	}
	throw new Error(`unclosed string at ${start}`);
}

const OPENERS = new Set(["(", "{", "["]);
const CLOSERS = new Set([")", "}", "]"]);

/** The index just past a string literal or line comment at `i`, or -1. */
function skipNonCode(text: string, i: number): number {
	if (text[i] === '"') return skipString(text, i);
	if (text[i] !== "/" || text[i + 1] !== "/") return -1;
	const end = text.indexOf("\n", i);
	return end < 0 ? text.length : end;
}

/** The index just past the bracket that closes the one at `open`. */
function skipBalanced(text: string, open: number): number {
	let depth = 0;
	let i = open;
	while (i < text.length) {
		const skipped = skipNonCode(text, i);
		if (skipped >= 0) {
			i = skipped;
			continue;
		}
		const c = text[i] ?? "";
		if (OPENERS.has(c)) depth++;
		if (CLOSERS.has(c) && --depth === 0) return i + 1;
		i++;
	}
	throw new Error(`unclosed bracket at ${open}`);
}

/** The text from `marker` to the brace that closes the block opening after it. */
function block(text: string, marker: string): string {
	const start = text.indexOf(marker);
	expect(start, marker).toBeGreaterThanOrEqual(0);
	const open = text.indexOf("{", start);
	return text.slice(start, skipBalanced(text, open));
}

/** The content closure of every `Section` in a pane, without header or footer. */
function sectionBodies(pane: string): string[] {
	const bodies: string[] = [];
	for (const match of pane.matchAll(/(?<![\w.])Section\s*([({])/g)) {
		let i = (match.index ?? 0) + match[0].length - 1;
		if (match[1] === "(") {
			i = skipBalanced(pane, i);
			while (/\s/.test(pane[i] ?? "")) i++;
		}
		expect(pane[i], "a Section opens a content closure").toBe("{");
		bodies.push(pane.slice(i + 1, skipBalanced(pane, i) - 1));
	}
	return bodies;
}

/** Adds one logical line to the statements: a modifier or `else` joins the one before. */
function addStatement(statements: string[], raw: string): void {
	const line = raw.trim();
	if (!line || /^(let|var)\s/.test(line)) return;
	if (/^(\.|else\b)/.test(line) && statements.length > 0) {
		statements[statements.length - 1] += ` ${line}`;
	} else {
		statements.push(line);
	}
}

/**
 * The rows a section's content closure holds: one per top-level statement,
 * so a conditional block is 1 row and a modifier line joins its control.
 */
function rows(body: string): string[] {
	const statements: string[] = [];
	let current = "";
	let i = 0;
	while (i < body.length) {
		const c = body[i] ?? "";
		const skipped = skipNonCode(body, i);
		const end =
			skipped >= 0 ? skipped : OPENERS.has(c) ? skipBalanced(body, i) : -1;
		if (end >= 0) {
			if (c !== "/") current += body.slice(i, end);
			i = end;
			continue;
		}
		if (c === "\n") {
			addStatement(statements, current);
			current = "";
		} else {
			current += c;
		}
		i++;
	}
	addStatement(statements, current);
	return statements;
}

/** A row that stands alone by design: the pane's master switch or a destructive reset. */
const ALONE_BY_DESIGN = [
	"$controller.dictationEnabled",
	'LabeledContent("Reset All Settings")',
];

const PANES = [
	"SettingsAppearancePane",
	"SettingsGeneralPane",
	"SettingsNotificationsPane",
	"SettingsDictationPane",
];

describe("Settings rows after the 2.000 removals", () => {
	const panes = read(`${settings}/SettingsStudioPanes.swift`);

	test("the section reader counts rows by structure", () => {
		const sample = [
			"Picker(",
			'    "Notify",',
			"    selection: $x",
			") {",
			'    Text("a")',
			"}",
			'.accessibilityLabel("Notify")',
			"// a comment",
			"if shows {",
			'    Toggle("A", isOn: $a)',
			'    Toggle("B", isOn: $b)',
			"} else {",
			'    Text("\\(count) s")',
			"}",
		].join("\n");
		expect(rows(sample).length).toBe(2);
		expect(sectionBodies('Section("T") { A()\nB() } footer: { C() }')).toEqual([
			" A()\nB() ",
		]);
	});

	test("no section of the 4 panes holds a single row that belongs elsewhere", () => {
		const lone: string[] = [];
		let sections = 0;
		for (const name of PANES) {
			const pane = block(panes, `struct ${name}: View`);
			for (const body of sectionBodies(pane)) {
				sections++;
				const held = rows(body);
				expect(held.length, `${name}: an empty section`).toBeGreaterThan(0);
				if (held.length > 1) continue;
				if (ALONE_BY_DESIGN.some((marker) => held[0]?.includes(marker)))
					continue;
				lone.push(`${name}: ${held[0]?.slice(0, 60)}`);
			}
		}
		expect(sections).toBeGreaterThan(12);
		expect(lone).toEqual([]);
	});

	test("the one sound row sits with the Notifications status row", () => {
		const pane = block(panes, "struct SettingsNotificationsPane: View");
		expect(
			pane.includes('Section("Alert Sounds")'),
			"an Alert Sounds section",
		).toBe(false);
		const first = sectionBodies(pane)[0] ?? "";
		expect(first).toContain('LabeledContent("Notifications")');
		expect(first).toContain("soundPicker(sounds: sounds)");
	});

	test("no hint names a Settings section that the removals took", () => {
		const extras = read(`${settings}/DesktopExtras.swift`);
		const limitAlerts = block(extras, "struct LimitAlertsPreference: View");
		for (const gone of ["Alert Sounds", "Usage Limits", "sets the sound"])
			expect(limitAlerts.includes(gone), gone).toBe(false);

		const sectionTitles = new Set(
			Array.from(panes.matchAll(/Section\("([^"]+)"\)/g), (m) => m[1]),
		);
		const pointers = Array.from(
			(panes + extras).matchAll(
				/(?:Appearance|General|Notifications|Dictation|Shortcuts) → ([A-Z][A-Za-z ]+[a-z])/g,
			),
			(m) => m[1] ?? "",
		);
		expect(pointers.filter((title) => !sectionTitles.has(title))).toEqual([]);
	});

	test("the 2 rows that open System Settings use one button title", () => {
		const policies = read(
			`${macos}/Sources/Helpers/NotificationPolicies.swift`,
		);
		const notification = block(
			policies,
			"static func actionTitle(for status: UNAuthorizationStatus) -> String",
		);
		expect(notification.includes('"Fix"'), "a Fix title").toBe(false);
		const denied = notification.match(/case \.denied:\s*return "([^"]+)"/);
		const deniedJoined = notification.match(
			/case [^:]*\.denied[^:]*:\s*return "([^"]+)"/,
		);
		const notificationTitle = denied?.[1] ?? deniedJoined?.[1];

		const dictation = read(
			`${macos}/Sources/Features/Dictation/DictationPermissionMenuPolicy.swift`,
		);
		const openCase = block(dictation, "case .openSystemSettings:");
		const dictationTitle = openCase.match(/actionTitle: "([^"]+)"/)?.[1];

		expect(dictationTitle).toBe("Open Settings");
		expect(notificationTitle).toBe(dictationTitle);

		const native = read(
			`${macos}/Tests/Terminal/ServiceNotificationPayloadTests.swift`,
		);
		expect(native).toContain(
			'NotificationAuthorizationStatusPolicy.actionTitle(for: .denied) == "Open Settings"',
		);
	});

	test("the preview's sample command is a yen command that exists", () => {
		const preview = read(`${settings}/SettingsStudioPreview.swift`);
		const sample = preview.match(/\("yen", [^)]*\), \(" ([a-z-]+)"/);
		expect(sample, "the preview shows a yen command").not.toBeNull();
		const command = sample?.[1] ?? "";
		expect(
			existsSync(join(repoRoot, "yen-cli/commands/core", command)),
			`yen ${command}`,
		).toBe(true);
	});
});
