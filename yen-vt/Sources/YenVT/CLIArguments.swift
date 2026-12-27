/// The `--key=value` arguments of one action.
struct CLIArguments {
    enum Failure: Error, Equatable {
        case help, invalidField, invalidValue, valueRequired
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
}
