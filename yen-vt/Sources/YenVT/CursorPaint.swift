import CoreText
import GhosttyVt

struct CursorPaint {
    let column: Int
    let row: Int
    let block: Bool
    let color: RGB
    let alpha: UInt8
    let textColor: RGB
    let rectangles: [CGRect]

    init?(_ frame: FrameModel, scale: CGFloat, font: CTFont, underlineTop: Int? = nil) {
        guard let cursor = frame.cursor, cursor.visible,
              !(frame.focused && cursor.blinking && !frame.cursorBlinkOn),
              frame.lines.indices.contains(cursor.y), ComposedText(frame) == nil else { return nil }
        let cells = frame.lines[cursor.y].cells
        guard cells.indices.contains(cursor.x) else { return nil }
        // The trailing column can have its own style, even when the cursor spans both cells.
        let cell = cells[cursor.x]
        let (ink, paper) = cell.colors(in: frame)
        column = cell.leadingColumn(cursor.x)
        row = cursor.y
        let fill = frame.cursorColor ?? frame.cursorColors.fill?.resolve(ink: ink, paper: paper) ?? frame.foreground
        let mark = frame.lines[row].mark(column)
        let under = frame.paint.paper(cells[column].colors(in: frame, mark: mark).background,
                                      alpha: frame.paint.alpha(of: cells[column], mark: mark), over: frame.background)
        (color, alpha) = frame.paint.contrasted(fill, alpha: frame.focused ? frame.paint.cursorAlpha : 255, over: under)
        textColor = frame.cursorColors.text?.resolve(ink: ink, paper: paper) ?? frame.background
        let width = CGFloat(frame.cellWidth) * scale
        let h = CGFloat(frame.cellHeight) * scale
        let x = CGFloat(column) * width
        let y = CGFloat(row) * h
        let w = cells[column].wide == 1 ? 2 * width : width
        let style = frame.focused ? cursor.style : GHOSTTY_CURSOR_STYLE_BLOCK_HOLLOW.rawValue
        block = style == GHOSTTY_CURSOR_STYLE_BLOCK.rawValue
        switch style {
        case GHOSTTY_CURSOR_STYLE_BAR.rawValue:
            rectangles = [CGRect(x: max(0, x - 1), y: y, width: 1, height: h)]
        case GHOSTTY_CURSOR_STYLE_UNDERLINE.rawValue:
            let drop = CTFontGetDescent(font) + CTFontGetUnderlinePosition(font)
            let top = underlineTop.map { CGFloat($0) } ?? min(h - 1, max(0, (h - drop * scale).rounded()))
            rectangles = [CGRect(x: x, y: y + top, width: w, height: 1)]
        case GHOSTTY_CURSOR_STYLE_BLOCK_HOLLOW.rawValue:
            rectangles = [
                CGRect(x: x, y: y, width: w, height: 1),
                CGRect(x: x, y: y + h - 1, width: w, height: 1),
                CGRect(x: x, y: y, width: 1, height: h),
                CGRect(x: x + w - 1, y: y, width: 1, height: h),
            ]
        default:
            rectangles = [CGRect(x: x, y: y, width: w, height: h)]
        }
    }
}
