/// The settings on the command line. They apply after the root files and before the included files.
struct ConfigurationArguments {
    private(set) var tokens: [ConfigurationScanner.Token] = []
    /// The words after `-e`.
    private(set) var command: [[UInt8]]?
    private(set) var diagnostics: [ConfigurationTraversal.Diagnostic] = []
    /// Only the command line can turn the root files off.
    private(set) var readsRootFiles = true

    /// The arguments without the name of the program.
    init(_ arguments: [[UInt8]]) {
        var families: Set<[UInt8]> = []
        for (index, argument) in arguments.enumerated() where argument.first != UInt8(ascii: "+") {
            let origin = ConfigurationFile.Origin(source: "cli", line: index + 1)
            if argument.elementsEqual("-e".utf8) {
                let words = Array(arguments[(index + 1)...])
                if words.isEmpty {
                    diagnostics.append(.init(origin: origin, issue: .missingCommand))
                } else {
                    command = words
                }
                return
            }
            guard argument.starts(with: "--".utf8) else {
                diagnostics.append(.init(origin: origin, issue: .invalidArgument(argument)))
                continue
            }
            let body = argument.dropFirst(2)
            let separator = body.firstIndex(of: UInt8(ascii: "="))
            let key = body[..<(separator ?? body.endIndex)]
            let value = separator.map { body[($0 + 1)...] }
            if key.elementsEqual("config-default-files".utf8) {
                let choice = value?.isEmpty == true ? nil : value.map { Array($0) }
                readsRootFiles = (try? Bool(choice)) ?? readsRootFiles
            }
            // The first family here replaces the families of the files instead of joining them.
            if key.starts(with: "font-family".utf8), ConfigurationValues.Key(bytes: Array(key)) != nil,
               value?.isEmpty == false, families.insert(Array(key)).inserted {
                tokens.append(ConfigurationScanner.token(key, [], origin: origin))
            }
            tokens.append(ConfigurationScanner.token(key, value, origin: origin))
        }
    }
}
