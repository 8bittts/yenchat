import CoreText

extension HostPane {
    public var needsConfirmQuit: Bool { pane != nil && !processExited }

    public var ttyName: String? { nil }

    public var selection: HostSelection? { nil }

    /// The word under the pointer, for Quick Look.
    public var wordAtPointer: (text: String, origin: CGPoint)? { nil }

    /// The regular face at its size in points.
    public var textFont: CTFont? { content?.physical?.font.font }

    public func text(visibleOnly: Bool) -> String { (try? pane?.screenText()) ?? "" }

    /// The cursor cell in view points from the top left, for the input method's window.
    public var cursorRect: CGRect? {
        guard let content, let cursor = content.lastCursor else { return nil }
        return content.projection?.imeRect(column: cursor.x, row: cursor.y)
    }
}
