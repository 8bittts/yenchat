struct ConfigurationBindings: Sendable {
    struct Diagnostic: Equatable, Sendable {
        enum Issue: Error, Equatable, Sendable { case valueRequired, invalidFormat, invalidAction }

        let origin: ConfigurationFile.Origin
        let issue: Issue
    }

    private(set) var root = BindingTable.macOSDefaults
    private(set) var diagnostics: [Diagnostic] = []

    // Zig compares table names byte for byte, including canonically equivalent Unicode spellings.
    private var tables: [[UInt8]: BindingTable] = [:]
    private var chainTable: [UInt8]?

    init(_ file: ConfigurationFile) {
        apply(file)
    }

    mutating func apply(_ file: ConfigurationFile) {
        for token in file.keybindTokens {
            switch token {
            case .entry(let entry):
                apply(entry.value.map { Array($0.utf8) }, at: entry.origin)
            case .malformed(let origin, _, let value):
                apply(value, at: origin)
            }
        }
        root.flush()
        for name in tables.keys { tables[name]?.flush() }
    }

    private mutating func apply(_ value: [UInt8]?, at origin: ConfigurationFile.Origin) {
        do { try assign(value) }
        catch { diagnostics.append(.init(origin: origin, issue: error)) }
    }

    func table(named name: String) -> BindingTable? {
        tables[Array(name.utf8)]
    }

    /// Query exactly one table. Activation and fallback belong to the caller.
    func binding(for event: KeyInput, in name: String? = nil) -> BindingTable.Entry? {
        guard let name else { return event.binding(in: root.entries) }
        return binding(for: event, in: Array(name.utf8))
    }

    func binding(for event: KeyInput, in name: [UInt8]) -> BindingTable.Entry? {
        guard let table = tables[name] else { return nil }
        return event.binding(in: table.entries)
    }

    private mutating func assign(_ value: [UInt8]?) throws(Diagnostic.Issue) {
        guard let value else { throw .valueRequired }
        if value.isEmpty || value.elementsEqual("clear".utf8) {
            root = value.isEmpty ? .macOSDefaults : BindingTable()
            tables = [:]
            chainTable = nil
            return
        }

        var body = value[...]
        var target: [UInt8]?
        if let slash = body.firstIndex(where: { "/+>=".utf8.contains($0) }),
           slash != body.startIndex, body[slash] == UInt8(ascii: "/") {
            let name = Array(body[..<slash])
            body = body[(slash + 1)...]
            if body.isEmpty {
                tables[name] = BindingTable()
                chainTable = nil
                return
            }
            // The pin creates a named table even if its first binding fails.
            if tables[name] == nil { tables[name] = BindingTable() }
            guard !body.starts(with: "chain=".utf8) else { throw .invalidFormat }
            target = name
        }

        let declaration: BindingDeclaration
        do { declaration = try BindingDeclaration(bytes: body) }
        catch { throw error == .invalidAction ? .invalidAction : .invalidFormat }
        if case .chain = declaration.target { target = chainTable }
        do {
            if let target {
                try tables[target, default: BindingTable()].apply(declaration)
            } else {
                try root.apply(declaration)
            }
        } catch { throw .invalidFormat }
        chainTable = target
    }
}
