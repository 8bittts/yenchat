// The inspector's text, with the labels of src/inspector/widgets.
import Foundation
import GhosttyVt

public struct InspectorSection: Sendable, Equatable {
    public struct Row: Sendable, Equatable, Identifiable {
        public let label: String, value: String
        public var color: RGB?
        /// Where labels can repeat.
        var number: Int?
        public var id: String { number.map(String.init) ?? label }
    }

    public let title: String
    public let rows: [Row]
}

private func row(_ label: String, _ value: String, _ color: RGB? = nil) -> InspectorSection.Row {
    .init(label: label, value: value, color: color)
}

private func row(_ label: String, _ value: Bool) -> InspectorSection.Row { row(label, value ? "yes" : "no") }

private func list(_ names: [String]) -> String { names.isEmpty ? "none" : names.joined(separator: ", ") }

private func hex(_ color: RGB) -> String { String(format: "#%02X%02X%02X", Int(color.r), Int(color.g), Int(color.b)) }

private func bytes(_ count: UInt64) -> String { "\(count) bytes (\(count / 1024) KiB)" }

private func codepoint(_ value: UInt32) -> String { String(format: "U+%04X", value) }

extension InspectorSnapshot {
    public var terminalSections: [InspectorSection] {
        let shift = mouse.shiftCapture.map { $0 ? "true" : "false" } ?? "unset"
        return [
            .init(title: "Terminal", rows: [
                row("Screen", screen),
                row("Working Directory", workingDirectory.isEmpty ? "none" : workingDirectory),
            ]),
            .init(title: "Layout", rows: [
                row("Grid", "\(columns)c × \(rows)r"),
                row("Pixels", "\(width)w × \(height)h"),
                row("Scroll Region", "T: \(margins.top)  B: \(margins.bottom)  L: \(margins.left)  R: \(margins.right)"),
            ]),
            .init(title: "Mouse", rows: [
                row("Event Mode", mouse.event), row("Format", mouse.format), row("Shape", mouse.shape),
                row("Shift Capture", shift),
            ]),
            .init(title: "Color", rows: [
                background.row("Background"), foreground.row("Foreground"), cursorColor.row("Cursor"),
            ]),
            .init(title: "Modes", rows: modes.map { row($0.label, "\($0.name), \($0.isOn ? "on" : "off")") }),
        ]
    }

    public var screenSections: [InspectorSection] {
        [
            .init(title: "Cursor", rows: [
                row("Position (x, y)", "(\(cursor.x), \(cursor.y))"),
            ] + cursor.style.rows + [
                row("Hyperlink", cursor.link ?? "none"),
                row("Pending Wrap", cursor.pendingWrap),
                row("Protected", cursor.protected),
            ]),
            .init(title: "Keyboard", rows: [
                row("Kitty Flags", list(keyboard.kittyFlags)),
                row("Xterm modify keys", keyboard.modifyOtherKeys),
            ]),
            .init(title: "Prompt", rows: [
                row("Seen", prompt.seen),
                row("Click Handling", prompt.click ?? "none"),
            ]),
            .init(title: "Kitty Graphics", rows: [
                row("Image Count", "\(images.placed)"),
                row("Placement Count", "\(images.placements)"),
                row("Memory Limit", bytes(images.limit)),
            ]),
        ]
    }
}

extension InspectorSnapshot.Replaceable {
    fileprivate func row(_ label: String) -> InspectorSection.Row {
        let sources = [program.map { "override: \(hex($0))" }, configured.map { "default: \(hex($0))" }]
        guard let shown = program ?? configured else { return .init(label: label, value: "none") }
        return .init(label: label, value: "\(hex(shown))  \(sources.compactMap(\.self).joined(separator: "  "))", color: shown)
    }
}

extension InspectorSnapshot.Style {
    fileprivate var rows: [InspectorSection.Row] {
        [
            foreground.row("Foreground"), background.row("Background"), underlineColor.row("Underline Color"),
            row("Underline", underline ?? "none"), row("Attributes", list(attributes)),
        ]
    }
}

extension InspectorSnapshot.StyleColor {
    fileprivate func row(_ label: String) -> InspectorSection.Row {
        switch self {
        case .none: .init(label: label, value: "default")
        case .palette(let index): .init(label: label, value: "palette \(index)")
        case .rgb(let color): .init(label: label, value: hex(color), color: color)
        }
    }
}

extension InspectorCell {
    public var sections: [InspectorSection] {
        let character = codepoint.map { value in
            [YenVT.codepoint(value), Unicode.Scalar(value).map { String(Character($0)) }].compactMap(\.self).joined(separator: " ")
        }
        return [
            .init(title: "Cell", rows: [
                row("Content", content),
                row("Codepoint", character ?? "none"),
                row("Extra Codepoints", list(combining.map(YenVT.codepoint))),
                row("Width Property", width),
                background.row("Cell Background"),
                row("Semantic Content", semantic),
                row("Protected", protected),
                row("Hyperlink", link ?? "none"),
                row("Row Flags", list(rowFlags)),
            ]),
            .init(title: "Style", rows: style.rows),
        ]
    }
}

extension InspectorPages {
    public var sections: [InspectorSection] {
        [
            .init(title: "Summary", rows: [
                row("Active Grid", "\(columns)c × \(rows)r"),
                row("Pages", "\(pages)"),
                row("Total Rows", "\(totalRows)"),
                row("Scrollback Limit", limitBytes.map { bytes(UInt64($0)) } ?? "none"),
                row("Scrollback Line Limit", limitLines.map(String.init) ?? "none"),
                row("Viewport", viewport),
            ]),
            .init(title: "Scrollbar", rows: [
                row("Total", "\(scrollbar.total)"), row("Offset", "\(scrollbar.offset)"), row("Length", "\(scrollbar.length)"),
            ]),
            .init(title: "Regions", rows: InspectorRegion.allCases.compactMap { region in
                regions[region].map { row(region.rawValue, "\($0) rows") }
            }),
            .init(title: "Memory", rows: [
                row("Resident Size", bytes(memory.resident)),
                row("Uncompressed Size", bytes(memory.raw)),
                row("Compressed Size", bytes(memory.encoded)),
                row("Compressed Pages", memory.supportsCompression ? "\(memory.compressedPages)" : "not supported"),
                row("Images", bytes(memory.images)),
            ]),
        ]
    }
}

extension InspectorSurface {
    public var sections: [InspectorSection] {
        let names: [UInt32: String] = [GHOSTTY_MOUSE_BUTTON_LEFT.rawValue: "L", GHOSTTY_MOUSE_BUTTON_MIDDLE.rawValue: "M",
                                       GHOSTTY_MOUSE_BUTTON_RIGHT.rawValue: "R"]
        return [
            .init(title: "Dimensions", rows: [
                row("Screen Size", "\(width)px × \(height)px"),
                row("Grid Size", "\(columns)c × \(rows)r"),
                row("Cell Size", "\(cellWidth)px × \(cellHeight)px"),
                row("Window Padding", "T=\(top) B=\(bottom) L=\(left) R=\(right) px"),
            ]),
            .init(title: "Font", rows: [
                row("Size (Points)", String(format: "%.2f pt", points)),
                row("Size (Pixels)", String(format: "%.2f px", pixels)),
            ]),
            .init(title: "Mouse", rows: [
                row("Hover Grid", grid(hover)),
                row("Hover Point", point(hover)),
                row("Click State", pressed.isEmpty ? "none" : pressed.map { names[$0] ?? "{\($0)}" }.joined(separator: " ")),
                row("Click Grid", grid(click)),
                row("Click Point", point(click)),
            ]),
        ]
    }

    private func grid(_ place: Place?) -> String {
        guard let place else { return "none" }
        return place.cell.map { "row=\($0.row), col=\($0.column)" } ?? "in the history"
    }

    private func point(_ place: Place?) -> String { place.map { "(\($0.x)px, \($0.y)px)" } ?? "none" }
}

extension InspectorEvent {
    /// The newest first, as the engine shows them.
    public static func sections(_ events: [InspectorEvent]) -> [InspectorSection] {
        events.isEmpty ? [] : [.init(title: "Events", rows: events.reversed().map {
            .init(label: "\($0.number)  \($0.kind.rawValue)", value: $0.text, number: $0.number)
        })]
    }
}

extension InspectorKey {
    /// The newest first. Not a member of Array, because the app's library exports only names of this module.
    public static func sections(_ keys: [InspectorKey]) -> [InspectorSection] {
        keys.isEmpty ? [] : [.init(title: "Keys", rows: keys.reversed().map(\.row))]
    }

    fileprivate var row: InspectorSection.Row {
        let kind = switch action {
        case .press: "Press"
        case .release: "Release"
        case .repeatPress: "Repeat"
        }
        let name = (mods + [key ?? (text.isEmpty ? "unidentified" : text)]).joined(separator: "+")
        let characters = text.unicodeScalars.map { String(format: "U+%X", $0.value) }.joined(separator: " ")
        var parts = ["UTF-8: \(characters.isEmpty ? "(empty)" : characters)", "PTY: \(sent.isEmpty ? "(no data)" : encoding)"]
        if !binding.isEmpty { parts.append("Binding: \(binding.joined(separator: ", "))") }
        return .init(label: "\(kind): \(name)\(composing ? " (composing)" : "")", value: parts.joined(separator: "  "), number: number)
    }

    private var encoding: String {
        sent.map { byte in
            switch byte {
            case 0x1b: "ESC "
            case 0x21...0x7e: String(UnicodeScalar(byte))
            default: String(format: "0x%X ", Int(byte))
            }
        }.joined().trimmingCharacters(in: .whitespaces)
    }
}
