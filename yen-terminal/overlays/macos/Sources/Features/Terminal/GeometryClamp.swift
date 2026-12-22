import AppKit

enum YENGeometryClamp {
    static func sanitize(size: NSSize, visibleSize: NSSize) -> NSSize {
        NSSize(
            width: min(size.width, visibleSize.width),
            height: min(size.height, visibleSize.height)
        )
    }

    static func sanitize(frame: NSRect, visibleFrame: NSRect) -> NSRect {
        guard frame.width > 0, frame.height > 0 else {
            return NSRect(origin: visibleFrame.origin, size: .zero)
        }

        let width = min(frame.width, visibleFrame.width)
        let height = min(frame.height, visibleFrame.height)
        let maxX = visibleFrame.maxX - width
        let maxY = visibleFrame.maxY - height
        let x = maxX >= visibleFrame.minX ? min(max(frame.origin.x, visibleFrame.minX), maxX) : visibleFrame.minX
        let y = maxY >= visibleFrame.minY ? min(max(frame.origin.y, visibleFrame.minY), maxY) : visibleFrame.minY

        return NSRect(x: x, y: y, width: width, height: height)
    }

    /// Where `NSWindow.center()` puts a window, on any display: `center()`
    /// takes the main display for a window that is not shown yet.
    static func centered(size: NSSize, on visibleFrame: NSRect) -> NSRect {
        sanitize(
            frame: NSRect(
                x: (visibleFrame.midX - size.width / 2).rounded(),
                y: (visibleFrame.minY + (visibleFrame.height - size.height) * 0.75).rounded(),
                width: size.width,
                height: size.height
            ),
            visibleFrame: visibleFrame
        )
    }

    /// The frame for a window that opens again: its last one, or centered when
    /// that was on another display.
    static func reopened(_ last: NSRect, on visibleFrame: NSRect) -> NSRect {
        guard visibleFrame.contains(NSPoint(x: last.midX, y: last.midY)) else {
            return centered(size: last.size, on: visibleFrame)
        }
        return sanitize(frame: last, visibleFrame: visibleFrame)
    }

    /// The frame itself while the user can grab its title bar, or else the frame
    /// moved inside the display that holds most of it. A frame larger than its only
    /// display is cut to that display.
    static func reachable(_ frame: NSRect) -> NSRect {
        let titleBar = NSRect(x: frame.minX, y: frame.maxY - 28, width: frame.width, height: 28)
        let grab = min(100, frame.width)
        let inReach = NSScreen.screens.contains {
            let part = $0.visibleFrame.intersection(titleBar)
            return part.height == titleBar.height && part.width >= grab
        }
        guard let visible = (NSScreen.holding(frame) ?? NSScreen.main)?.visibleFrame else { return frame }
        let fits = frame.width <= visible.width && frame.height <= visible.height
        let displays = NSScreen.screens.filter { $0.frame.intersects(frame) }.count
        if inReach, fits || displays > 1 { return frame }
        return sanitize(frame: frame, visibleFrame: visible)
    }
}

extension NSScreen {
    /// The display that holds the largest part of the frame, or nil when none holds any of it.
    static func holding(_ frame: NSRect) -> NSScreen? {
        screens
            .map { (screen: $0, part: $0.frame.intersection(frame)) }
            .filter { !$0.part.isEmpty }
            .max { $0.part.width * $0.part.height < $1.part.width * $1.part.height }?
            .screen
    }

    /// The display that shows the point. The pointer's top row is a display's `maxY`,
    /// which `NSRect.contains` leaves out.
    static func at(_ point: NSPoint) -> NSScreen? {
        screens.first { NSMouseInRect(point, $0.frame, false) }
    }
}

enum TerminalAuxiliaryAnchorPolicy {
    struct Candidate<Window> {
        let identity: ObjectIdentifier
        let window: Window
        let isEligible: Bool
    }

    nonisolated static func canAnchor(
        windowControllerIsTerminal: Bool,
        isQuickTerminal: Bool,
        isFullscreen: Bool,
        isMiniaturized: Bool,
        isVisible: Bool
    ) -> Bool {
        windowControllerIsTerminal && !isQuickTerminal && !isFullscreen && !isMiniaturized && isVisible
    }

    static func firstEligible<Window>(in candidates: [Candidate<Window>]) -> Window? {
        var seenCandidateIDs = Set<ObjectIdentifier>()
        for candidate in candidates {
            guard seenCandidateIDs.insert(candidate.identity).inserted else { continue }
            guard candidate.isEligible else { continue }
            return candidate.window
        }

        return nil
    }
}
