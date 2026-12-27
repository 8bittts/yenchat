import CoreText
import Foundation

extension CLIAction {
    /// The face that a pane uses for each character (src/cli/show_face.zig).
    static func showFace(_ system: CLISystem) throws(CLIArguments.Failure) -> Int32 {
        let request = try FaceRequest(system.arguments)
        guard request.errors.isEmpty else {
            system.output(request.errors.map { "config error: \($0)\n" }.joined())
            return 1
        }
        guard !request.scalars.isEmpty else {
            system.output("You must specify a codepoint with --cp or a string with --string\n")
            return 1
        }
        let configuration = CLIConfiguration(system, arguments: system.arguments)
        guard let faces = try? configuration.faces(system) else {
            system.output("Unable to get font grid\n")
            return 1
        }
        system.output(request.scalars.map { scalar in
            let shown = Unicode.Scalar(scalar).map { String($0) } ?? "\u{FFFD}"
            let digits = String(scalar, radix: 16, uppercase: true)
            let name = "U+\(digits.count < 2 ? "0" : "")\(digits) « \(shown) »"
            return switch faces.index(scalar, style: request.style, presentation: request.presentation) {
            case nil: "\(name) not found.\n"
            case .sprite: "\(name) is handled by YEN's internal sprites.\n"
            case .face(let style, let position):
                "\(name) found in face “\(CTFontCopyFamilyName(faces.face(style, position).font))”.\n"
            }
        }.joined())
        // The options of this action are no settings, so the configuration reports them too.
        let own = FaceRequest.options.map { ":\($0):" }
        let errors = configuration.errors.filter { error in
            !(error.hasPrefix("cli:") && own.contains { error.dropFirst(4).drop { $0.isNumber }.hasPrefix($0) })
        }
        system.write(Shown.bytes(errors.map { "config error: \($0)\n" }.joined()))
        return 0
    }
}

private extension CLIConfiguration {
    func faces(_ system: CLISystem) throws -> FaceList {
        let values = resolution.values
        var styles = PhysicalPaneSettings(configuration: theme.file).styles
        styles.fallbacks = FallbackFonts(system.fonts) { _ in }
        styles.codepoints = values.fontCodepointMap.items.map { .init(characters: $0.range, family: $0.family.string) }
        guard let file = system.fonts?.appending(path: FallbackFonts.regular) else { throw VTError.host("No fonts") }
        return try FaceList(PhysicalFont(data: Data(contentsOf: file), points: CGFloat(min(255, max(1, values.fontSize))),
                                         scale: 1, settings: nil, styles: styles))
    }
}

private struct FaceRequest {
    static let options = ["cp", "string", "style", "presentation"]
    /// In the order of the flag bits: bold is 1 and italic is 2.
    private static let styles = ["regular", "bold", "italic", "bold_italic"]

    private var codepoint: UInt32?
    private var text: String?
    private(set) var style = 0
    private(set) var presentation: FaceList.Presentation?
    /// An argument that is no option of this action can be a setting, so only the options have errors here.
    private(set) var errors: [String] = []

    var scalars: [UInt32] { (codepoint.map { [$0] } ?? []) + (text ?? "").unicodeScalars.map(\.value) }

    init(_ arguments: [String]) throws(CLIArguments.Failure) {
        for (index, argument) in arguments.enumerated() {
            if argument == "--help" || argument == "-h" { throw .help }
            guard argument.hasPrefix("--") else { continue }
            let parts = argument.dropFirst(2).split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false)
            let key = String(parts[0])
            guard Self.options.contains(key) else { continue }
            let value = parts.count == 2 ? String(parts[1]) : nil
            guard value == nil || !assign(value ?? "", to: key) else { continue }
            let problem = value.map { "invalid value \"\($0)\"" } ?? "value required"
            let choices = key == "style" ? ", valid values are: " + Self.styles.joined(separator: ", ") : ""
            errors.append("cli:\(index + 1):\(key): \(problem)\(choices)")
        }
    }

    /// An empty value restores the default.
    private mutating func assign(_ value: String, to key: String) -> Bool {
        switch key {
        case "cp":
            guard !value.isEmpty else { codepoint = nil; return true }
            guard case .success(let number) = CLIArguments.unsigned(value), number <= 0x10FFFF else { return false }
            codepoint = UInt32(number)
        case "style":
            guard let index = value.isEmpty ? 0 : Self.styles.firstIndex(of: value) else { return false }
            style = index
        case "presentation":
            guard ["", "text", "emoji"].contains(value) else { return false }
            presentation = value.isEmpty ? nil : value == "emoji" ? .emoji : .text
        default: text = value.isEmpty ? nil : value
        }
        return true
    }
}
