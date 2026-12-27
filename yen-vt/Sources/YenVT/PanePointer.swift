// The pointer over a pane: reported to a program that tracks the mouse, else a selection
// (Surface.zig: mouseButtonCallback, cursorPosCallback, selectionScrollTick).
import Dispatch
import GhosttyVt

/// Owned by the terminal queue.
struct PanePointer {
    /// Physical pixels from the top left of the pane's area.
    var x = 0.0, y = 0.0
    var mods: UInt16 = 0
    /// GhosttyMouseButton raw values.
    var pressed: Set<UInt32> = []
    /// When the last press that the gesture took happened.
    var pressTime: UInt64?
    var autoscroll: DispatchSourceTimer?

    var leftPressed: Bool { pressed.contains(GHOSTTY_MOUSE_BUTTON_LEFT.rawValue) }
    var shift: Bool { mods & UInt16(GHOSTTY_MODS_SHIFT) != 0 }
}

extension Pane {
    /// Where the cells lie in the area the host gives the pane; nil is the cell grid alone.
    var area: PaneArea? {
        get { core.perform { _ in input.area } }
        set { core.perform { _ in input.area = newValue } }
    }

    /// A press or release of a button where the pointer is. Answers whether the pane used it.
    func press(_ button: UInt32, down: Bool, mods: UInt16,
               timeNs: UInt64 = DispatchTime.now().uptimeNanoseconds) throws -> Bool {
        try core.perform { _ in
            if down { pointer.pressed.insert(button) } else { pointer.pressed.remove(button) }
            pointer.mods = mods
            let left = button == GHOSTTY_MOUSE_BUTTON_LEFT.rawValue
            if left, down, try extendsSelection(timeNs) {
                try pointerMoved()
                return true
            }
            if left, !down { try gesture(.release, timeNs: timeNs) }
            if try reportsPointer(), try !pointer.shift || programGetsShift() {
                try clearSelection()
                input.resetGesture()
                try report(down ? .press : .release, button: button)
                return true
            }
            if left, down { try gesture(.press, timeNs: timeNs) }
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
        // Shift keeps a drag in the pane, but plain motion is still reported.
        if try reportsPointer(), try !pointer.shift || pointer.pressed.isEmpty || programGetsShift() {
            return try report(.motion, button: pointer.pressed.min())
        }
        guard pointer.leftPressed, try input.gestureClickCount() > 0, try input.gestureHasAnchor() else { return }
        try gesture(.drag)
    }

    // MARK: Reports

    private func reportsPointer() throws -> Bool {
        guard input.settings.reportsMouse else { return false }
        return try core.flag(GHOSTTY_TERMINAL_DATA_MOUSE_TRACKING) == true
    }

    private func programGetsShift() throws -> Bool {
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
        case .autoscrollTick: clicks == 0
        case .drag, .deepPress: false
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
