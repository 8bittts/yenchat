import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// The operator's rule for 2.000 is one view per task: nothing opens a modal
// where the user can act in place. "Change Split Label" renames the pane in
// its own header, with the docked tab sidebar's inline field, instead of an
// alert with a text field.

const repoRoot = process.cwd();
const sources = join(repoRoot, "yen-terminal/overlays/macos/Sources");
const read = (path: string) => readFileSync(join(sources, path), "utf8");

const labelState = read("Features/Splits/SplitPaneLabelState.swift");
const splitTree = read("Features/Splits/TerminalSplitTreeView.swift");
const palette = read("Features/Command Palette/TerminalCommandPalette.swift");

function body(source: string, signature: string): string {
	const start = source.indexOf(signature);
	expect(start, signature).toBeGreaterThan(-1);
	const open = source.indexOf("{", start + signature.length - 1);
	let depth = 0;
	for (let index = open; index < source.length; index++) {
		if (source[index] === "{") depth++;
		if (source[index] === "}") depth--;
		if (depth === 0) return source.slice(open, index + 1);
	}
	throw new Error(`unbalanced body for ${signature}`);
}

const header = body(splitTree, "private struct SplitPaneLabelView: View {");
const leaf = body(splitTree, "private struct TerminalSplitLeaf: View {");

describe("split label renames inline in the split header", () => {
	test("the split label state presents no alert", () => {
		for (const modal of [
			"NSAlert",
			"runModal",
			"beginSheetModal",
			"promptSplitPaneLabel",
		]) {
			expect(labelState, modal).not.toContain(modal);
		}
	});

	test("the header holds the inline field with the alert's spoken label", () => {
		expect(header).toContain("InlineRenameField(");
		expect(header).toContain('.accessibilityLabel("Change Split Label")');
		expect(header).toContain(
			'.accessibilityHint("Leave blank to use the automatic pane label.")',
		);
		expect(header).toContain(
			'.accessibilityLabel("Rename split label: \\(title)")',
		);
	});

	test("the pencil and the palette action start the inline edit", () => {
		expect(body(header, "private func renameSurface()")).toContain(
			"surfaceView.beginSplitPaneLabelEdit()",
		);
		const action = body(palette, "func presentSplitLabelRenamePrompt()");
		expect(action).toContain("surfaceView.beginSplitPaneLabelEdit()");
		expect(action).not.toContain("prompt");
	});

	test("the palette does not take focus back from the field when it closes", () => {
		const types = read(
			"Features/Command Palette/TerminalCommandPaletteTypes.swift",
		);
		const suppress = body(
			types,
			"static func shouldSuppressSurfaceRefocusOnDismiss(",
		);
		expect(suppress).toMatch(
			/case "workspace:rename-split-label"[^\n]*:\n\s+return true/,
		);
		expect(body(palette, "private func restoreSurfaceFocusThen(")).toContain(
			"suppressSurfaceRefocusOnDismiss = true",
		);
	});

	test("ending the edit with Return or Escape returns focus to the pane's terminal", () => {
		const end = body(header, "private func endLabelEdit(");
		expect(end).toContain("labelState.endEdit(");
		expect(end).toContain("focusSurface()");
		expect(end).toContain("SplitPaneLabelFocus.");
		expect(end).toContain("makeFirstResponder(surfaceView)");
	});

	test("an open edit keeps the header shown in a zoomed or small pane", () => {
		expect(leaf).toContain("isEditing: labelState.isEditing");
	});

	test("the field sits over the title row, so the header keeps its metrics", () => {
		expect(header).toContain(".overlay(alignment: .leading)");
		expect(header).toContain(".frame(width: 32, height: 32)");
		expect(header).toContain(
			".padding(.vertical, SettingsSpacing.controlSpacing)",
		);
		expect(header).toContain(
			".padding(.leading, YENDesignTokens.contentInset)",
		);
	});
});
