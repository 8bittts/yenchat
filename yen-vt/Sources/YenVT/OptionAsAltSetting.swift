import Carbon

public struct OptionAsAltSetting: Sendable {
    public enum Diagnostic: Error, Equatable, CustomStringConvertible {
        case valueRequired
        case invalidValue(String)

        public var description: String {
            switch self {
            case .valueRequired: "value required"
            case .invalidValue(let value): "invalid value \"\(value)\""
            }
        }
    }

    private var override: OptionAsAlt?

    public init() {}

    init(_ value: OptionAsAlt) { override = value }

    /// The input source that the engine's default depends on.
    @MainActor static var currentLayoutID: String? {
        guard let source = TISCopyCurrentKeyboardLayoutInputSource()?.takeRetainedValue(),
              let id = TISGetInputSourceProperty(source, kTISPropertyInputSourceID) else { return nil }
        return Unmanaged<CFString>.fromOpaque(id).takeUnretainedValue() as String
    }

    /// Accept the file reader's token after trimming and unquoting. A bare key has no token.
    public mutating func assign(_ token: String?) throws(Diagnostic) {
        guard let token else { throw .valueRequired }
        switch token {
        case "": override = nil
        case "false": override = OptionAsAlt.none
        case "true": override = .both
        case "left": override = .left
        case "right": override = .right
        default: throw .invalidValue(token)
        }
    }

    public func resolved(layoutID: String?) -> OptionAsAlt {
        if let override { return override }
        switch layoutID {
        case "com.apple.keylayout.US", "com.apple.keylayout.USInternational": return .both
        default: return .none
        }
    }

    public func apply(to pane: Pane, layoutID: String?) {
        pane.optionAsAlt = resolved(layoutID: layoutID)
    }
}
