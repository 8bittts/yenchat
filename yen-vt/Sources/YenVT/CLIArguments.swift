/// The `--key=value` arguments of one action.
struct CLIArguments {
    enum Failure: Error, Equatable {
        case help, invalidField, invalidValue, valueRequired, invalidCharacter, overflow, fileNotFound

        /// The name of the error in the engine's messages.
        var engineName: String { "\(self)".prefix(1).uppercased() + "\(self)".dropFirst() }
    }

    /// Assigns one option. An empty value restores the default.
    struct Option {
        let assign: (String?) throws(Failure) -> Void

        static func flag(_ initial: Bool = false, _ set: @escaping (Bool) -> Void) -> Self {
            Self { value throws(Failure) in
                switch value {
                case "": set(initial)
                case nil, "1", "t", "T", "true": set(true)
                case "0", "f", "F", "false": set(false)
                default: throw .invalidValue
                }
            }
        }

        /// The first name is the default.
        static func choice(_ names: [String], _ set: @escaping (String) -> Void) -> Self {
            Self { value throws(Failure) in
                guard let value else { throw .valueRequired }
                guard value.isEmpty || names.contains(value) else { throw .invalidValue }
                set(value.isEmpty ? names[0] : value)
            }
        }

        static func duration(_ set: @escaping (ConfigurationValues.Duration?) -> Void) -> Self {
            Self { value throws(Failure) in
                guard let value else { throw .valueRequired }
                guard !value.isEmpty else { return set(nil) }
                guard let duration = try? ConfigurationValues.Duration(Array(value.utf8)) else { throw .invalidValue }
                set(duration)
            }
        }

        static func text(_ set: @escaping (String?) -> Void) -> Self {
            Self { value throws(Failure) in
                guard let value else { throw .valueRequired }
                set(value.isEmpty ? nil : value)
            }
        }
    }

    /// Every argument that does not name an action.
    let values: [String]

    init(_ arguments: [String]) { values = arguments.filter { !$0.hasPrefix("+") } }

    func parse(_ options: [String: Option], showsHelp: Bool = true) throws(Failure) {
        for argument in values {
            if showsHelp && (argument == "--help" || argument == "-h") { throw .help }
            guard argument.hasPrefix("--") else { throw .invalidField }
            let parts = argument.dropFirst(2).split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false)
            guard let option = options[String(parts[0])] else { throw .invalidField }
            try option.assign(parts.count == 2 ? String(parts[1]) : nil)
        }
    }

    /// A number with the prefixes and separators of a Zig integer.
    static func unsigned(_ text: String) -> Result<UInt64, Failure> {
        let radixes: [Substring: Int] = ["0x": 16, "0o": 8, "0b": 2]
        let radix = radixes[Substring(text.prefix(2).lowercased())]
        let digits = radix == nil ? text[...] : text.dropFirst(2)
        guard let first = digits.first, first != "_", digits.last != "_",
              digits.utf8.allSatisfy({ $0 == 0x5f || Character(Unicode.Scalar($0)).hexDigitValue.map { $0 < radix ?? 10 } ?? false })
        else { return .failure(.invalidCharacter) }
        return UInt64(digits.filter { $0 != "_" }, radix: radix ?? 10).map { .success($0) } ?? .failure(.overflow)
    }
}
