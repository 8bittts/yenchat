// The pointer over a pane: reported to a program that tracks the mouse, else a selection
// (Surface.zig: mouseButtonCallback, cursorPosCallback, selectionScrollTick).
import Dispatch
import GhosttyVt

/// Owned by the terminal queue.
struct PanePointer {
    /// Physical pixels from the top left of the pane's area; negative while the pointer is not over it.
    var x = -1.0, y = -1.0
    var overLink = false
    var mods: UInt16 = 0
    /// GhosttyMouseButton raw values.
    var pressed: Set<UInt32> = []
    /// Each button keeps its press destination through the release, even if Shift changes.
    var reported: Set<UInt32> = []
    /// Where the left button last went down.
    var leftPress: (x: Double, y: Double)?
    /// When the last press that the gesture took happened.
    var pressTime: UInt64?
    var autoscroll: DispatchSourceTimer?
    var forcePressed = false
    /// Scrolled pixels that do not make a cell yet.
    var restX = 0.0, restY = 0.0

    var leftPressed: Bool { pressed.contains(GHOSTTY_MOUSE_BUTTON_LEFT.rawValue) }
    var localLeftDrag: Bool { leftPressed && !reported.contains(GHOSTTY_MOUSE_BUTTON_LEFT.rawValue) }
    var shift: Bool { mods & UInt16(GHOSTTY_MODS_SHIFT) != 0 }

    /// Add a scroll distance and take whole cells. The engine drops what is left after them.
    mutating func cells(_ rest: WritableKeyPath<Self, Double>, _ distance: Double, cell: UInt32) -> Int {
        let total = self[keyPath: rest] + distance
        let cells = Int(Int32(saturating: total / Double(cell)))
        self[keyPath: rest] = cells == 0 && total.isFinite ? total : 0
        return cells
    }
}

extension Pane {
    /// Where the cells lie in the area the host gives the pane; nil is the cell grid alone.
    var area: PaneArea? {
        get { core.perform { _ in input.area } }
        set { core.perform { _ in input.area = newValue } }
    }

    /// A press or release of a button where the pointer is. Answers whether the pane used it.
    /// `released` runs when the left button ends a gesture, and answers whether it used the click.
    func press(_ button: UInt32, down: Bool, mods: UInt16, timeNs: UInt64 = DispatchTime.now().uptimeNanoseconds,
               released: () throws -> Bool = { false }) throws -> Bool {
        try core.perform { _ in
            pointer.mods = mods
            let left = button == GHOSTTY_MOUSE_BUTTON_LEFT.rawValue
            if down {
                pointer.pressed.insert(button)
                if left { pointer.leftPress = (pointer.x, pointer.y) }
                pointer.reported.remove(button)
                if left, try extendsSelection(timeNs) {
                    try pointerMoved()
                    return true
                }
            } else {
                let wasPressed = pointer.pressed.remove(button) != nil
                if pointer.reported.remove(button) != nil {
                    if try reportsPointer() { try report(.release, button: button) }
                    return true
                }
                if left {
                    try gesture(.release, timeNs: timeNs)
                    if try released() || clickPrompt() { return true }
                }
                if wasPressed { return false }
            }
            if try reportsPointer(), try !pointer.shift || programGetsShift() {
                if left || !pointer.localLeftDrag {
                    try clearSelection()
                    input.resetGesture()
                }
                try report(down ? .press : .release, button: button)
                if down { pointer.reported.insert(button) }
                return true
            }
            if left, down {
                try gesture(.press, timeNs: timeNs)
                // A double click takes a whole URL instead of a word.
                if try input.gestureClickCount() == 2, let url = try pointedURL() { try core.setSelection(url) }
            }
            return false
        }
    }

    func movePointer(x: Double, y: Double, mods: UInt16) throws {
        try core.perform { _ in
            pointer.x = x
            pointer.y = y
            pointer.mods = mods
            try pointerMoved()
        }
    }

    private func pointerMoved() throws {
        if !pointer.localLeftDrag, try reportsPointer(), pointer.pressed.isEmpty || !pointer.reported.isEmpty {
            return try report(.motion, button: pointer.reported.min())
        }
        guard pointer.leftPressed, try input.gestureClickCount() > 0, try input.gestureAnchor() != nil else { return }
        try gesture(.drag)
    }

    /// A force press on the left button selects the word under it and ends the drag.
    func setPressure(deep: Bool) throws {
        try core.perform { _ in
            guard deep != pointer.forcePressed else { return }
            pointer.forcePressed = deep
            if deep, pointer.leftPressed { try gesture(.deepPress) }
        }
    }

    // MARK: Scroll

    /// Positive distances are up and left: pixels when precise, else ticks of a wheel.
    func scroll(x: Double, y: Double, precise: Bool) throws {
        try core.perform { _ in
            let grid = core.geometry, factor = input.settings.scrollMultiplier
            // macOS reports a slow tick as 0.1, and it must still scroll.
            let ticks = y == 0 ? 0 : y > 0 ? max(y, 1) : min(y, -1)
            let up = pointer.cells(\.restY, precise ? y * factor.precise : ticks * Double(grid.cellHeight) * factor.discrete,
                                   cell: grid.cellHeight)
            let left = precise ? pointer.cells(\.restX, x, cell: grid.cellWidth) : Int(Int32(saturating: x.rounded()))
            let reports = try reportsPointer()
            if reports { try clearSelection() }
            if try scrollsWithArrows() { return try sendArrows(up) }
            if reports {
                try reportWheel(up, GHOSTTY_MOUSE_BUTTON_FOUR, GHOSTTY_MOUSE_BUTTON_FIVE)
                return try reportWheel(left, GHOSTTY_MOUSE_BUTTON_SIX, GHOSTTY_MOUSE_BUTTON_SEVEN)
            }
            if up != 0 { try scroll(by: -up) }
        }
    }

    /// Mode 1007 on the alternate screen, for a program that does not track the mouse.
    private func scrollsWithArrows() throws -> Bool {
        guard try core.onAlternateScreen(), try !input.tracksMouse() else { return false }
        return try mode(1007)
    }

    /// A program gets one report for each cell, and no screen has more cells than this in a row or column.
    private static func reported(_ cells: Int) -> Int { Int(UInt16(clamping: cells.magnitude)) }

    private func sendArrows(_ up: Int) throws {
        guard up != 0 else { return }
        try clearSelection()
        let key = (try mode(1) ? "\u{1b}O" : "\u{1b}[") + (up > 0 ? "A" : "B")
        write(Array(String(repeating: key, count: Self.reported(up)).utf8))
    }

    private func reportWheel(_ cells: Int, _ positive: GhosttyMouseButton, _ negative: GhosttyMouseButton) throws {
        for _ in 0..<Self.reported(cells) { try report(.press, button: (cells > 0 ? positive : negative).rawValue) }
    }

    // MARK: Modifier keys

    /// Follow the modifier keys to a link.
    func followModifiers(_ key: KeyInput) throws -> LinkHover? {
        try core.perform { _ in
            guard key.mods != pointer.mods else { return nil }
            pointer.mods = key.mods
            return try followLink()
        }
    }

    /// The shape that shows what a drag does while modifier keys are down (surface_mouse.zig, keyToMouseShape).
    func pointerShape(after key: KeyInput) throws -> String? {
        try core.perform { _ in
            guard KeyMap.isModifier(key.key), !pointer.overLink else { return nil }
            let rectangle = key.mods & UInt16(GHOSTTY_MODS_ALT) != 0
            let tracks = try input.tracksMouse()
            if rectangle, !tracks || pointer.shift { return "crosshair" }
            return pointer.shift ? "text" : try core.pointerShape()
        }
    }

    // MARK: Reports

    private func reportsPointer() throws -> Bool {
        guard input.settings.reportsMouse else { return false }
        return try input.tracksMouse()
    }

    func programGetsShift() throws -> Bool {
        let requested = try core.flag(GHOSTTY_TERMINAL_DATA_MOUSE_SHIFT_CAPTURE)
        return switch input.settings.shiftCapture {
        case .never: false
        case .always: true
        case .whenRequested: requested ?? false
        case .unlessRefused: requested ?? true
        }
    }

    private func report(_ action: MouseInput.Action, button: UInt32?) throws {
        try send(mouse: MouseInput(action: action, button: button, mods: pointer.mods, x: Float(pointer.x),
                                   y: Float(pointer.y), anyButtonPressed: !pointer.pressed.isEmpty))
    }

    // MARK: Selection

    /// Shift-click moves the end of the selection, unless it comes soon enough to be a repeat click.
    private func extendsSelection(_ timeNs: UInt64) throws -> Bool {
        guard pointer.shift, try !programGetsShift(), try input.gestureClickCount() > 0,
              try core.selection() != nil, let last = pointer.pressTime else { return false }
        return timeNs > last && timeNs - last > input.settings.clickIntervalNs
    }

    private func gesture(_ kind: GestureKind, timeNs: UInt64 = 0) throws {
        if kind == .press { pointer.pressTime = timeNs }
        let selection = try input.gesture(kind, x: pointer.x, y: pointer.y, mods: pointer.mods, timeNs: timeNs,
                                          geometry: core.geometry)
        try setAutoscroll(input.gestureAutoscrolls())
        let clicks = try input.gestureClickCount()
        let keeps = switch kind {
        case .release: true
        // A repeat click with nothing under it keeps what the first click left.
        case .press: selection == nil && clicks > 1
        case .deepPress: selection == nil
        case .autoscrollTick: clicks == 0
        case .drag: false
        }
        if keeps { return }
        try core.setSelection(selection)
        display.request()
    }

    /// Scroll one row each 15 ms while a drag is held past the top or bottom (termio/Thread.zig, selection_scroll_ms).
    private func setAutoscroll(_ on: Bool) {
        guard on != (pointer.autoscroll != nil) else { return }
        pointer.autoscroll?.cancel()
        pointer.autoscroll = nil
        guard on else { return }
        // Not the terminal queue: the handler can drop the last reference to the pane, which then waits for that queue.
        let timer = DispatchSource.makeTimerSource(queue: .global(qos: .userInteractive))
        timer.schedule(deadline: .now() + .milliseconds(15), repeating: .milliseconds(15))
        timer.setEventHandler { [weak self] in
            guard let self else { return }
            core.perform { _ in
                guard pointer.autoscroll != nil else { return }
                do { try gesture(.autoscrollTick) } catch { setAutoscroll(false) }
            }
        }
        pointer.autoscroll = timer
        timer.resume()
    }
}
