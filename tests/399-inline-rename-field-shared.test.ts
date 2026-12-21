import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// The split header reuses the docked tab sidebar's inline rename field, so
// both renames look and behave the same. The field moved to one shared view;
// the sidebar's look and keys must not change with the move.

const repoRoot = process.cwd();
const sources = join(repoRoot, "yen-terminal/overlays/macos/Sources");
const read = (path: string) => readFileSync(join(sources, path), "utf8");

const field = read("Helpers/InlineRenameField.swift");
const sidebar = read("Features/TabSidebar/TabSidebarView.swift");
const splitTree = read("Features/Splits/TerminalSplitTreeView.swift");

describe("one inline rename field for the tab sidebar and the split header", () => {
	test("the shared field keeps the sidebar's style", () => {
		for (const line of [
			".textFieldStyle(.plain)",
			".padding(.horizontal, 6)",
			".padding(.vertical, 4)",
			"RoundedRectangle(cornerRadius: 7, style: .continuous)",
			".fill(foreground.opacity(0.08))",
			".stroke(accentColor.opacity(0.45), lineWidth: 1)",
			".frame(maxWidth: .infinity, alignment: .leading)",
		]) {
			expect(field, line).toContain(line);
		}
	});

	test("the shared field keeps the sidebar's keys and focus", () => {
		expect(field).toMatch(/\.onSubmit \{\s+onCommit\(\)\s+\}/);
		expect(field).toMatch(/\.onExitCommand \{\s+onCancel\(\)\s+\}/);
		expect(field).toMatch(
			/\.onAppear \{\s+DispatchQueue\.main\.async \{\s+focus\.wrappedValue = true/,
		);
		expect(field).toMatch(
			/\.onChange\(of: focus\.wrappedValue\) \{ _, focused in\s+guard !focused else \{ return \}\s+onFocusLost\(\)/,
		);
	});

	test("the sidebar renders the shared field with its own font, color and accent", () => {
		expect(sidebar).not.toContain("TextField(");
		const call = sidebar.slice(sidebar.indexOf("InlineRenameField("));
		expect(call).toContain('prompt: "Untitled Tab"');
		expect(call).toContain("font: YENTypography.body.weight(.medium)");
		expect(call).toContain("foreground: .primary");
		expect(call).toContain("accentColor: accentColor");
		expect(call).toContain("focus: $titleFieldFocused");
		expect(call).toMatch(
			/onFocusLost: \{\s+guard isEditingTitle else \{ return \}\s+commitInlineRename\(\)/,
		);
	});

	test("the split header uses the same field and the system accent", () => {
		expect(splitTree).not.toContain("TextField(");
		const call = splitTree.slice(splitTree.indexOf("InlineRenameField("));
		expect(call).toContain("accentColor: Color.selectionAccent");
		expect(call).toContain("focus: $labelFieldFocused");
	});
});
