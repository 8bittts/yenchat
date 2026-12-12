#!/usr/bin/env python3
"""Show an undone window on the next turn and keep its typed tab title."""

import sys

OLD_SHOW = """        let tabColor: TerminalTabColor
    }

    convenience init(_ yen: YEN.App, with undoState: UndoState) {
        self.init(yen, withSurfaceTree: undoState.surfaceTree)

        // Show the window and restore its frame
        showWindow(nil)
        if let window {"""

NEW_SHOW = """        let tabColor: TerminalTabColor
        let titleOverride: String?
    }

    convenience init(_ yen: YEN.App, with undoState: UndoState) {
        self.init(yen, withSurfaceTree: undoState.surfaceTree)
        queueUndoneWindow(undoState)
    }

    /// Show on the next turn. This window's tabbing mode is `.preferred` until
    /// the turn `awakeFromNib` queued, and showing it now makes AppKit tab it
    /// onto another terminal window. `newWindow` waits for the same reason.
    private func queueUndoneWindow(_ undoState: UndoState) {
        scheduleInitialPresentation {
            self.finishUndoneWindow(undoState)
        }
    }

    /// Show a window restored by undo once AppKit will leave it as a window.
    private func finishUndoneWindow(_ undoState: UndoState) {
        titleOverride = undoState.titleOverride
        showWindow(nil)
        if let window {"""

OLD_STATE = """            tabColor: (window as? TerminalWindow)?.tabColor ?? .none)"""

NEW_STATE = """            tabColor: (window as? TerminalWindow)?.tabColor ?? .none,
            titleOverride: titleOverride)"""


def main() -> None:
    path = sys.argv[1]
    with open(path, encoding="utf-8") as handle:
        text = handle.read()
    if "func finishUndoneWindow" in text and "titleOverride: titleOverride)" in text:
        print("undo window restore already aligned (idempotent skip)")
        return
    if OLD_SHOW not in text or OLD_STATE not in text:
        print("undo window restore anchor not found", file=sys.stderr)
        sys.exit(1)
    text = text.replace(OLD_SHOW, NEW_SHOW, 1).replace(OLD_STATE, NEW_STATE, 1)
    with open(path, "w", encoding="utf-8") as handle:
        handle.write(text)
    print("Undo window shows on the next turn and keeps its tab title")


if __name__ == "__main__":
    main()
