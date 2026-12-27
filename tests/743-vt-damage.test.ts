import { expect, test } from "bun:test";
import { SwiftProgram } from "./fixtures/swift-program";

const damage = new SwiftProgram(
	[
		"yen-vt/Sources/YenVT/FrameModel.swift",
		"yen-vt/Sources/YenVT/PanePaint.swift",
	],
	() => `
struct RGBColor: Equatable, Sendable { var red, green, blue: UInt8 }
enum ConfigurationColors {
    enum TerminalColor: Equatable, Sendable { case rgb(RGBColor), cellForeground, cellBackground }
}
func frame(_ y: Int = 0, background: RGB = RGB(0,0,0)) -> FrameModel {
    let lines = (0..<4).map { RowModel(id: [UInt64($0)], revision: 1, cells: [], selection: nil) }
    return FrameModel(cols: 8, rows: 4, cellWidth: 8, cellHeight: 16,
        background: background, foreground: RGB(255,255,255), cursorColor: nil,
        lines: lines, cursor: CursorModel(x: 1, y: y, visible: true, style: 0, blinking: true),
        images: [], dirty: "clean", rowsRebuilt: 0, rowsReused: 4, held: false)
}
func clipped(_ frame: FrameModel, _ row: Int) -> ClosedRange<Int> { row...row }
let first = frame()
print(first.rowsToDraw(after: nil, inkRows: clipped))
print(first.rowsToDraw(after: first, inkRows: clipped))
print(frame(2).rowsToDraw(after: first, inkRows: clipped))
var next = first
next.lines[3].selection = 1...2
print(next.rowsToDraw(after: first, inkRows: clipped))
print(first.rowsToDraw(after: next, inkRows: clipped))
next = first
next.lines[1] = RowModel(id: [1], revision: 3, cells: [], selection: nil)
print(next.rowsToDraw(after: first, inkRows: clipped))
next.lines.swapAt(2,3)
print(next.rowsToDraw(after: first, inkRows: clipped))
next = first
next.focused = false
print(next.rowsToDraw(after: first, inkRows: clipped))
next = first
next.cursorBlinkOn = false
print(next.rowsToDraw(after: first, inkRows: clipped))
next = first
next.preedit = "한"
print(first.rowsToDraw(after: next, inkRows: clipped))
print(frame(background: RGB(1,2,3)).rowsToDraw(after: first, inkRows: clipped))
print(first.rowsToDraw(after: first, redrawAll: true, inkRows: clipped))
next = first
next.lines[1] = RowModel(id: [1], revision: 2, cells: [], selection: nil)
print(next.rowsToDraw(after: first) { frame, row in
    frame.lines[row].revision == 1 ? -2...row : row...2
})
print(first.rowsToDraw(after: next) { frame, row in
    frame.lines[row].revision == 2 ? row...5 : row...row
})
next = first
next.paint.selectionBackground = .cellForeground
print(next.rowsToDraw(after: first, inkRows: clipped))
`,
);

test("redraw only rows that differ from the presented frame, including overlays and skipped updates", () => {
	expect(
		damage
			.run([])
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line)),
	).toEqual([
		[0, 1, 2, 3],
		[],
		[0, 2],
		[3],
		[3],
		[1],
		[1, 2, 3],
		[0],
		[0],
		[0],
		[0, 1, 2, 3],
		[0, 1, 2, 3],
		[0, 1, 2],
		[1, 2, 3],
		[0, 1, 2, 3],
	]);
});
