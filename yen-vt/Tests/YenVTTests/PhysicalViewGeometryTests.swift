import Foundation
import Testing
@testable import YenVT

struct PhysicalViewGeometryTests {
    private let content = CGRect(x: -3.5, y: 4.25, width: 100.25, height: 65.75)

    private func fit(_ scale: Int = 2, _ rect: CGRect? = nil, points: CGFloat = 16) throws -> PhysicalViewGeometry {
        let root = try #require(ProcessInfo.processInfo.environment["YEN_VT_SCRATCH"])
        let url = URL(fileURLWithPath: root).appendingPathComponent("JetBrainsMono-Regular.ttf")
        let font = try PhysicalFont(data: Data(contentsOf: url), points: points, scale: scale)
        return try PhysicalViewGeometry(content: rect ?? content, font: font, scale: scale)
    }

    @Test func fitsWholePhysicalCellsAtEachScale() throws {
        let single = try fit(1)
        #expect(single.grid == Geometry(cols: 10, rows: 3, cellWidth: 10, cellHeight: 21))
        #expect(single.layerFrame == CGRect(x: -3.5, y: 4.25, width: 100, height: 63))
        #expect(single.padding == CGSize(width: 0.25, height: 2.75))
        let double = try fit()
        #expect(double.grid == Geometry(cols: 10, rows: 3, cellWidth: 19, cellHeight: 42))
        #expect(double.layerFrame == CGRect(x: -3.5, y: 4.25, width: 95, height: 63))
        #expect(double.drawableSize == CGSize(width: 190, height: 126))
        #expect(double.padding == CGSize(width: 5.25, height: 2.75))
        #expect(double.imeRect(column: 9, row: 2) == CGRect(x: 82, y: 46.25, width: 9.5, height: 21))
        #expect(double.imeRect(column: -1, row: 0) == nil)
        #expect(double.imeRect(column: 0, row: 3) == nil)
        #expect(double.imeRect(column: Int.max, row: 0) == nil)
    }

    @Test func halfPointRowsAndExactFit() throws {
        let rect = CGRect(x: 1.5, y: -2, width: 19.5, height: 43.5)
        let view = try fit(2, rect, points: 11)
        #expect(view.grid == Geometry(cols: 3, rows: 3, cellWidth: 13, cellHeight: 29))
        #expect(view.padding == .zero)
        #expect(view.imeRect(column: 1, row: 1) == CGRect(x: 8, y: 12.5, width: 6.5, height: 14.5))
        let smaller = CGRect(x: 0, y: 0, width: rect.width.nextDown, height: rect.height.nextDown)
        let below = try fit(2, smaller, points: 11)
        #expect(below.grid.cols == 2 && below.grid.rows == 2)
    }

    @Test func signedInputIsNotSnappedOrClipped() throws {
        let view = try fit()
        #expect(try view.selectionPoint(CGPoint(x: 1.25, y: 14.75)) == CGPoint(x: 9.5, y: 21))
        #expect(try view.selectionPoint(CGPoint(x: -4.125, y: 4)) == CGPoint(x: -1.25, y: -0.5))
        #expect(try view.selectionPoint(CGPoint(x: 92, y: 68)) == CGPoint(x: 191, y: 127.5))
        let p = try view.mousePoint(CGPoint(x: -4.25, y: 4.5))
        #expect(p.x == -1.5 && p.y == 0.5)
    }

    @Test func encoderReceivesPhysicalXY() throws {
        try VTLibrary.bootstrap()
        let view = try fit()
        let core = try TerminalCore(geometry: view.grid, scrollback: .reference, label: "projection")
        let encoder = try InputEncoder(core: core, optionAsAlt: .none)
        core.write(Array("\u{1b}[?1000h\u{1b}[?1016h".utf8))
        let p = try view.mousePoint(CGPoint(x: -4.25, y: 4.5))
        let event = MouseInput(action: .press, button: 1, x: p.x, y: p.y, anyButtonPressed: true)
        #expect(try encoder.encode(event, geometry: view.grid).isEmpty)
        core.write(Array("\u{1b}[?1002h".utf8))
        let bytes = try encoder.encode(event, geometry: view.grid)
        #expect(bytes == Array("\u{1b}[<0;-2;1M".utf8))
    }

    @Test func gestureUsesPhysicalThreshold() throws {
        try VTLibrary.bootstrap()
        let view = try fit()
        let core = try TerminalCore(geometry: view.grid, scrollback: .reference, label: "gesture")
        let encoder = try InputEncoder(core: core, optionAsAlt: .none)
        core.write(Array("abcde".utf8))
        let start = try view.selectionPoint(CGPoint(x: -3, y: 5))
        _ = try encoder.gesture(.press, x: start.x, y: start.y, timeNs: 1, geometry: view.grid)
        for (x, text) in [(10.75, "a"), (11.499, "a"), (11.5, "ab")] {
            let p = try view.selectionPoint(CGPoint(x: x, y: 5))
            let selection = try #require(try encoder.gesture(.drag, x: p.x, y: p.y, timeNs: 2, geometry: view.grid))
            let actual = try core.text(selection: selection)
            #expect(actual == text)
        }
    }

    @Test func initialLayoutDefersOnlyAnOtherwiseValidGrid() throws {
        let path = try #require(ProcessInfo.processInfo.environment["YEN_VT_SCRATCH"])
        let data = try Data(contentsOf: URL(fileURLWithPath: path).appendingPathComponent("JetBrainsMono-Regular.ttf"))
        func prepare(_ width: CGFloat, _ height: CGFloat, _ left: CGFloat = 0) throws -> PhysicalPaneLayout? {
            try PhysicalPaneLayout(data: data, points: 16, scale: 2, size: CGSize(width: width, height: height),
                                   insets: NSEdgeInsets(top: 0, left: left, bottom: 0, right: 0))
        }
        #expect(try prepare(12, 21, 2.51) == nil)
        #expect(try prepare(0, 0) == nil)
        let fit = try #require(try prepare(12, 21, 2.5))
        #expect(fit.geometry.grid == Geometry(cols: 1, rows: 1, cellWidth: 19, cellHeight: 42))
        #expect(fit.geometry.layerFrame == CGRect(x: 2.5, y: 0, width: 9.5, height: 21))
        #expect(throws: VTError.self) { try prepare(0, 0, -1) }
        #expect(throws: VTError.self) { try prepare(0, 0, .nan) }
        #expect(throws: VTError.self) { try prepare(0, 40000) }
        #expect(throws: VTError.self) { try prepare(40000, 0) }
    }

    @Test func rejectsInvalidOrUnrepresentableFits() throws {
        let path = try #require(ProcessInfo.processInfo.environment["YEN_VT_SCRATCH"])
        let data = try Data(contentsOf: URL(fileURLWithPath: path).appendingPathComponent("JetBrainsMono-Regular.ttf"))
        let font = try PhysicalFont(data: data, points: 16, scale: 2)
        for scale in [0, -1, 3] {
            #expect(throws: VTError.self) { try PhysicalViewGeometry(content: content, font: font, scale: scale) }
        }
        for size in [CGSize(width: 9.499, height: 21), CGSize(width: 9.5, height: 20.999),
                     CGSize(width: -12, height: 100), CGSize(width: 32775, height: 30),
                     CGSize(width: 25, height: 32781)] {
            #expect(throws: VTError.self) {
                try PhysicalViewGeometry(content: CGRect(origin: .zero, size: size), font: font, scale: 2)
            }
        }
        let one = try fit(2, CGRect(x: 0, y: 0, width: 9.5, height: 21))
        #expect(one.grid.cols == 1 && one.grid.rows == 1)
        #expect(one.padding == .zero)
    }
}

extension PhysicalViewGeometryTests {
    @Test func rejectsUnsafePointConversions() throws {
        let view = try fit()
        for x in [CGFloat.nan, .infinity, -.infinity, .greatestFiniteMagnitude] {
            #expect(throws: VTError.self) { try view.selectionPoint(CGPoint(x: x, y: 0)) }
            #expect(throws: VTError.self) { try view.mousePoint(CGPoint(x: 0, y: x)) }
        }
        // Conversion to Float can round even Int32.max up to 2^31.
        #expect(throws: VTError.self) { try view.mousePoint(CGPoint(x: 1073741820, y: 0)) }
    }
}

extension PhysicalViewGeometryTests {
    @Test func rejectsFontMeasuredForAnotherScale() throws {
        let root = try #require(ProcessInfo.processInfo.environment["YEN_VT_SCRATCH"])
        let url = URL(fileURLWithPath: root).appendingPathComponent("JetBrainsMono-Regular.ttf")
        let data = try Data(contentsOf: url)
        for (measured, supplied) in [(1, 2), (2, 1)] {
            let font = try PhysicalFont(data: data, points: 16, scale: measured)
            #expect(throws: VTError.self) {
                try PhysicalViewGeometry(content: content, font: font, scale: supplied)
            }
            let valid = try PhysicalViewGeometry(content: content, font: font, scale: measured)
            #expect(try PhysicalViewGeometry.fitting(content, font: font) == valid)
        }
    }

    @Test func failedScaleCommitDoesNotBorrowCurrentRevision() throws {
        var switches = PaneTestSwitches()
        switches.resizeError = { $0.cellWidth == 19 ? EIO : nil }
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 60"), switches: switches)
        defer { pane.close() }
        var single = try fit(1)
        try #require(try single.commit(to: pane))
        let committed = pane.geometry
        var double = try fit(2)
        let proposal = double
        try #require(proposal.grid.revision != committed.revision)
        #expect(throws: VTError.host("TIOCSWINSZ failed: errno \(EIO)")) {
            try double.commit(to: pane)
        }
        #expect(pane.geometry == committed)
        #expect(double == proposal)
    }
}
