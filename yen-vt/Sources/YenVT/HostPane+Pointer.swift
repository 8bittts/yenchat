import CoreGraphics
import Foundation
import GhosttyVt

/// Points are measured from the top left of the pane.
extension HostPane {
    public var mouseCaptured: Bool { (try? pane?.input.tracksMouse()) == true }

    /// Answers whether the pane used the press.
    public func press(_ button: HostButton, down: Bool, mods: UInt16) -> Bool {
        guard let pane = fittedPane() else { return false }
        showPointer()
        var used = false
        attempt {
            var selected: [ClipboardContent]?
            var link: PaneLink?
            used = try pane.press(button.value, down: down, mods: mods) {
                selected = try pane.copyOnSelect()
                link = try pane.clickedLink()
                return link != nil
            }
            copyOnSelect(selected, to: pane.inputSettings.copyOnSelect)
            if let link { open(link) }
            guard !used, down else { return }
            if button == .middle { try pasteWithMiddleButton(pane) }
            if button == .right { used = try pressRight(pane) }
        }
        return used
    }

    public func movePointer(to point: CGPoint, mods: UInt16) {
        pointer = point
        guard let pane = fittedPane() else { return }
        showPointer()
        attempt {
            try pane.movePointer(x: point.x * CGFloat(scale), y: point.y * CGFloat(scale), mods: mods)
            show(try pane.followLink())
        }
    }

    /// Precise distances are pixels, and others are ticks of a wheel. A momentum event scrolls like any other.
    public func scroll(x: Double, y: Double, precise: Bool, momentum: UInt8) {
        guard let pane = fittedPane() else { return }
        showPointer()
        attempt { try pane.scroll(x: x, y: y, precise: precise) }
    }

    /// The stages of `NSEvent.stage`; 2 is a force press.
    public func setPressure(stage: UInt32) {
        guard let pane = fittedPane() else { return }
        attempt { try pane.setPressure(deep: stage == 2) }
    }

    /// The pane, told where its cells lie now.
    private func fittedPane() -> Pane? {
        guard let pane = start(), let area = cellArea else { return nil }
        pane.area = area
        return pane
    }

    var cellArea: PaneArea? {
        guard let content, let projection = content.projection else { return nil }
        let factor = CGFloat(projection.scale)
        return PaneArea(width: UInt32(content.bounds.width * factor), height: UInt32(content.bounds.height * factor),
                        left: UInt32(projection.layerFrame.minX * factor), top: UInt32(projection.layerFrame.minY * factor))
    }

    private func pasteWithMiddleButton(_ pane: Pane) throws {
        switch pane.inputSettings.middleClick {
        case .selection: _ = try paste(from: .selection, pane)
        case .clipboard: _ = try paste(from: .standard, pane)
        case .ignore: break
        }
    }

    /// False leaves the press to the app, which shows its menu.
    private func pressRight(_ pane: Pane) throws -> Bool {
        let action = pane.inputSettings.rightClick
        if action == .menu { return false }
        if action == .ignore { return true }
        let selected = action == .paste ? nil : try pane.copySelection(.mixed)
        if let selected { _ = delegate?.panePerform(.copy(selected, .standard)) }
        try pane.clearSelection()
        if action == .paste || action == .copyOrPaste && selected == nil {
            _ = try paste(from: .standard, pane)
        }
        return true
    }

    // MARK: Links

    private func show(_ hover: LinkHover?) {
        switch hover {
        case .over(let preview):
            delegate?.paneSent(.mouseShape("pointer"))
            if let preview { delegate?.paneSent(.linkHover(preview)) }
        case .off(let shape):
            delegate?.paneSent(.mouseShape(shape))
            delegate?.paneSent(.linkHover(nil))
        case nil: break
        }
    }

    private func open(_ link: PaneLink) {
        let target = link.kind == .osc8 ? link.text : existingFile(link.text) ?? link.text
        delegate?.paneSent(.openURL(target, link.kind))
    }

    /// The file a relative path names in the program's folder. The engine resolves the path without the file system.
    private func existingFile(_ path: String) -> String? {
        let folder = reports.folder
        guard !path.hasPrefix("/"), folder.hasPrefix("/") else { return nil }
        let parts = (folder + "/" + path).split(separator: "/").reduce(into: [Substring]()) { parts, part in
            if part == ".." { _ = parts.popLast() } else if part != "." { parts.append(part) }
        }
        let resolved = "/" + parts.joined(separator: "/")
        return FileManager.default.fileExists(atPath: resolved) ? resolved : nil
    }

    // MARK: Visibility

    func hidePointer() {
        guard !pointerHidden else { return }
        pointerHidden = true
        delegate?.paneSent(.mouseVisible(false))
    }

    func showPointer() {
        guard pointerHidden else { return }
        pointerHidden = false
        delegate?.paneSent(.mouseVisible(true))
    }

    /// Change the pointer as a key goes to the program.
    func followKey(_ key: KeyInput, _ pane: Pane) throws {
        if pane.inputSettings.hidesPointerWhileTyping, key.action == .press, !key.text.isEmpty { hidePointer() }
        show(try pane.followModifiers(key))
        let shape = try pane.pointerShape(after: key)
        if let shape, !pointerHidden { delegate?.paneSent(.mouseShape(shape)) }
    }
}

private extension HostButton {
    var value: UInt32 {
        switch self {
        case .left: GHOSTTY_MOUSE_BUTTON_LEFT.rawValue
        case .right: GHOSTTY_MOUSE_BUTTON_RIGHT.rawValue
        case .middle: GHOSTTY_MOUSE_BUTTON_MIDDLE.rawValue
        case .other(let button): button
        }
    }
}
