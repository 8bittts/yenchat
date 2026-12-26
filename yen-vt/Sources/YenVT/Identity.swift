// What the pane tells programs it is. The library's defaults differ from the
// reference, so the pane answers with the Phase 1 identity rows
// (rebuild/rows/entry-identity.jsonl: EID-xtversion, EID-da1, EID-da2,
// EID-term, EID-term-program, EID-colorterm). tests/217 compares these
// constants with those rows.

public struct Identity: Sendable, Equatable {
    /// XTVERSION reply text: `yen <version>` (EID-xtversion).
    public var xtversion: String
    /// DA1 conformance level and features (EID-da1). Feature 52, clipboard
    /// access, is reported only while clipboard writes are allowed, as the
    /// reference does.
    public var da1Conformance: UInt16
    public var da1Features: [UInt16]
    public var da1ClipboardFeature: UInt16
    /// DA2 device type, firmware version and ROM number (EID-da2).
    public var da2: (UInt16, UInt16, UInt16)
    /// The XTGETTCAP TN answer and the default TERM before explicit child overrides.
    public var terminfoName: String
    /// Whether to register the identity callbacks at all. False answers with
    /// the library's defaults; only the negative control uses it.
    public var answersQueries: Bool

    public static func == (a: Identity, b: Identity) -> Bool {
        a.xtversion == b.xtversion && a.da1Conformance == b.da1Conformance && a.da1Features == b.da1Features
            && a.da1ClipboardFeature == b.da1ClipboardFeature && a.da2 == b.da2 && a.terminfoName == b.terminfoName
            && a.answersQueries == b.answersQueries
    }

    /// The reference identity for an app version such as `1.0.313`.
    public static func yen(version: String) -> Identity {
        Identity(xtversion: "yen \(version)", da1Conformance: 62, da1Features: [22], da1ClipboardFeature: 52,
                 da2: (1, 10, 0), terminfoName: IdentityEnvironment.term, answersQueries: true)
    }

    /// The library's own answers, for the negative control only.
    public static let libraryDefaults = Identity(
        xtversion: "", da1Conformance: 0, da1Features: [], da1ClipboardFeature: 0, da2: (0, 0, 0),
        terminfoName: IdentityEnvironment.term, answersQueries: false)
}

/// The default environment values for a pane child (EID-term,
/// EID-term-program, EID-colorterm); the host adds the rest explicitly.
public enum IdentityEnvironment {
    public static let term = "xterm-yen"
    public static let termProgram = "yen"
    public static let colorTerm = "truecolor"
}
