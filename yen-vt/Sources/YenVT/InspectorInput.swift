// The inspector's panels "Surface" and "Keyboard" (src/inspector/widgets/surface.zig and key.zig).
import GhosttyVt

public struct InspectorSurface: Sendable, Equatable {
    /// Physical pixels, and the cell of the active area; nil in the history.
    public struct Place: Sendable, Equatable {
        public var x = 0, y = 0
        public var cell: Cell?
    }

    public struct Cell: Sendable, Equatable {
        public var column = 0, row = 0
    }

    public var width = 0, height = 0
    public var columns = 0, rows = 0, cellWidth = 0, cellHeight = 0
    public var top = 0, bottom = 0, left = 0, right = 0
    public var points = 0.0, pixels = 0.0
    /// From the first cell; nil while the pointer is not over the pane.
    public var hover: Place?
    /// From the corner of the pane.
    public var click: Place?
    /// GhosttyMouseButton raw values.
    public var pressed: [UInt32] = []
}

/// One key as the pane took it.
public struct InspectorKey: Sendable, Equatable {
    /// Counts the keys since the recording began.
    public let number: Int
    public let action: KeyInput.Action
    /// The name in a key binding, or nil for a key that has none.
    public let key: String?
    public let mods: [String]
    public let text: String
    public let composing: Bool
    /// The actions of the binding that ran.
    public internal(set) var binding: [String] = []
    /// What the program got, or will get when a sequence ends without a binding.
    public internal(set) var sent: [UInt8] = []
}

struct InspectorKeyLog {
    static let limit = 50

    let isSecure: () -> Bool
    var keys: [InspectorKey] = []
    /// Keys whose press is here. Any other release or repeat belongs to a press that was not to be kept.
    private var held: Set<UInt32> = []
    /// An action can send another key before its own key is done.
    private var open: [InspectorKey?] = []
    private var count = 0
    /// A composition that began in secret can end later, in more than one part.
    private var hidesComposition = false
    /// The key that brings those parts. The app sends each one as a press without a release.
    private var partKey: UInt32?

    init(isSecure: @escaping () -> Bool) { self.isSecure = isSecure }

    /// A key that is not to be kept. Whatever it does later belongs to it, also when an earlier press of it is here.
    mutating func skip(_ input: KeyInput) {
        held.remove(input.key.rawValue)
        if input.composing { (hidesComposition, partKey) = (true, nil) }
        _ = isSecretComposition(input)
    }

    /// Only another plain key shows that the composition is over.
    private mutating func isSecretComposition(_ input: KeyInput) -> Bool {
        guard hidesComposition, input.action != .release, !input.composing else { return hidesComposition }
        if partKey == nil { partKey = input.key.rawValue }
        hidesComposition = partKey == input.key.rawValue
        return hidesComposition
    }

    mutating func begin(_ input: KeyInput) {
        if isSecretComposition(input) { return open.append(nil) }
        switch input.action {
        case .press: held.insert(input.key.rawValue)
        case .release: guard held.remove(input.key.rawValue) != nil else { return open.append(nil) }
        case .repeatPress: guard held.contains(input.key.rawValue) else { return open.append(nil) }
        }
        let mods = [(GHOSTTY_MODS_SHIFT, "Shift"), (GHOSTTY_MODS_CTRL, "Ctrl"), (GHOSTTY_MODS_ALT, "Alt"), (GHOSTTY_MODS_SUPER, "Super")]
        count += 1
        open.append(InspectorKey(
            number: count, action: input.action, key: input.key == GHOSTTY_KEY_UNIDENTIFIED ? nil : BindingTrigger.keyNames[input.key.rawValue],
            mods: mods.filter { input.mods & UInt16($0.0) != 0 }.map(\.1), text: input.text, composing: input.composing))
    }

    mutating func ran(_ action: String) {
        if !open.isEmpty { open[open.count - 1]?.binding.append(action) }
    }

    mutating func sent(_ bytes: [UInt8]) {
        if !open.isEmpty { open[open.count - 1]?.sent += bytes }
    }

    mutating func finish() {
        guard let key = open.popLast() ?? nil else { return }
        keys.append(key)
        if keys.count > Self.limit { keys.removeFirst() }
    }
}

extension Pane {
    func inspectSurface(_ area: PaneArea, points: Double, scale: Double) throws -> InspectorSurface {
        try core.perform { t in
            let grid = core.geometry
            let width = Int(grid.cols) * Int(grid.cellWidth), height = Int(grid.rows) * Int(grid.cellHeight)
            var shown = InspectorSurface(
                width: Int(area.width), height: Int(area.height), columns: Int(grid.cols), rows: Int(grid.rows),
                cellWidth: Int(grid.cellWidth), cellHeight: Int(grid.cellHeight), top: Int(area.top),
                bottom: Int(area.height) - Int(area.top) - height, left: Int(area.left),
                right: Int(area.width) - Int(area.left) - width, points: points, pixels: points * scale,
                pressed: pointer.pressed.sorted())
            if pointer.x >= 0, pointer.y >= 0 {
                let cell = input.cell(x: pointer.x, y: pointer.y, grid), bar = try core.scrollbar()
                // Rows of the viewport that lie above the active area are history.
                let row = Int(cell.y) + Int(bar.offset) + Int(bar.len) - Int(bar.total)
                shown.hover = .init(x: Int(pointer.x) - shown.left, y: Int(pointer.y) - shown.top,
                                    cell: row < 0 ? nil : .init(column: Int(cell.x), row: row))
            }
            if let press = pointer.leftPress, var anchor = try input.gestureAnchor() {
                var point = GhosttyPointCoordinate()
                let isActive = try vtValue(ghostty_terminal_point_from_grid_ref(t, &anchor, GHOSTTY_POINT_TAG_ACTIVE, &point),
                                           "terminal_point_from_grid_ref")
                shown.click = .init(x: Int(press.x), y: Int(press.y),
                                    cell: isActive ? .init(column: Int(point.x), row: Int(point.y)) : nil)
            }
            return shown
        }
    }
}
