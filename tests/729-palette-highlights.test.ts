import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { swiftBlock } from "./fixtures/swift-block";

const palette = "yen-terminal/overlays/macos/Sources/Features/Command Palette";
const read = (name: string) => readFileSync(`${palette}/${name}.swift`, "utf8");

test("only visible literal matches are bold, in accent text off the selected row, without changing rank", () => {
	const highlight = "struct CommandPaletteHighlight";
	const driver = String.raw`
import SwiftUI
extension Color {
    static var selectionAccentText: Color { .orange }
}
enum TerminalCommandPaletteView {
    struct PaletteActionDescriptor {
        let title: String
        var subtitle: String? = nil
        var description: String? = nil
        var searchTags: [String] = []
        var orderKey: String? = nil
    }
}
${read("TerminalCommandPaletteSearch")}
${highlight} ${swiftBlock(read("CommandPalette"), highlight)}

func check(_ query: String, _ label: String, _ expected: [String]) {
    // The selected row is tinted with the accent, where accent text falls under 4.5:1.
    for (selected, color) in [(false, Color.selectionAccentText), (true, .primary)] {
        let result = CommandPaletteHighlight(query: query).text(label, isSelected: selected)
        precondition(String(result.characters) == label)
        let matches = result.runs.compactMap { run -> String? in
            guard run.foregroundColor != nil || run.inlinePresentationIntent != nil else { return nil }
            precondition(run.foregroundColor == color)
            precondition(run.inlinePresentationIntent == .stronglyEmphasized)
            return String(result[run.range].characters)
        }
        precondition(matches == expected, "\(query) in \(label): \(matches)")
    }
}
check("  tAb\n", "Tab: Move TAB", ["Tab", "TAB"])
check("  ", "New Tab", [])
check("nt", "New Tab", [])
check("café", "👩🏽‍💻 Cafe\u{301}", ["Cafe\u{301}"])
check("tab", "Open a tab here", ["tab"])
check("ss", "Straße", [])
check("👩", "👩🏽‍💻", [])
check("tab", "İ Tab", ["Tab"])
let rows = TerminalCommandPaletteSearchEngine.matches(query: "nt", actions: [
    .init(title: "Print"),
    .init(title: "New Tab", searchTags: ["nt"]),
    .init(title: "NT tools"),
    .init(title: "NTerm"),
    .init(title: "Action", subtitle: "NT sessions")
])
precondition(rows.map(\.title) == ["NT tools", "New Tab", "NTerm", "Action", "Print"])
check("nt", rows[1].title, [])
check("nt", rows[3].subtitle!, ["NT"])
print("passed")
`;
	const result = Bun.spawnSync(["/usr/bin/swift", "-"], {
		stdin: Buffer.from(driver),
	});
	expect(result.exitCode, result.stderr.toString()).toBe(0);
	expect(result.stdout.toString().trim()).toBe("passed");
}, 60_000);
