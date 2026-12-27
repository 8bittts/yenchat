struct ConfigurationBindings: Sendable {
    struct Diagnostic: Equatable, Sendable {
        enum Issue: Error, Equatable, Sendable {
            case valueRequired, invalidFormat, invalidAction
            case invalidRemap([UInt8])
        }

        let origin: ConfigurationFile.Origin
        let issue: Issue
    }

    private(set) var root = BindingTable.macOSDefaults
    private(set) var diagnostics: [Diagnostic] = []

    // Zig compares table names byte for byte, including canonically equivalent Unicode spellings.
    private(set) var tables: [[UInt8]: BindingTable] = [:]
    /// The names of the tables, in the order that the files name them.
    private(set) var tableNames: [[UInt8]] = []
    private var chainTable: [UInt8]?
    private(set) var remaps = ModifierRemaps()

    init(_ file: ConfigurationFile) {
        apply(file)
    }

    mutating func apply(_ file: ConfigurationFile) {
        for token in file.tokens {
            switch token {
            case .entry(let entry):
                apply(entry.key, entry.value.map { Array($0.utf8) }, at: entry.origin)
            case .malformed(let origin, let key, let value):
                apply(String(decoding: key, as: UTF8.self), value, at: origin)
            }
        }
        root.flush()
        for name in tables.keys { tables[name]?.flush() }
    }

    private mutating func apply(_ key: String, _ value: [UInt8]?, at origin: ConfigurationFile.Origin) {
        do {
            switch key {
            case "keybind": try assign(value)
            case "key-remap": try remaps.assign(value)
            default: break
            }
        } catch {
            diagnostics.append(.init(origin: origin, issue: error))
        }
    }

    func table(named name: String) -> BindingTable? {
        table(named: Array(name.utf8))
    }

    func table(named name: [UInt8]) -> BindingTable? {
        tables[name]
    }

    /// Apply surface remaps to raw input for one table. Activation and fallback belong to the caller.
    /// Direct configuration checks use KeyInput.binding(in:) with the original event.
    func binding(for event: KeyInput, in name: String? = nil) -> BindingTable.Entry? {
        guard let name else { return binding(for: event, in: root.entries) }
        return binding(for: event, in: Array(name.utf8))
    }

    func binding(for event: KeyInput, in name: [UInt8]) -> BindingTable.Entry? {
        guard let table = table(named: name) else { return nil }
        return binding(for: event, in: table.entries)
    }

    /// All lookup overloads take raw input, including each subsequent key of a sequence.
    func binding(for event: KeyInput, in entries: [BindingTrigger: BindingTable.Entry]) -> BindingTable.Entry? {
        bindingInput(for: event).binding(in: entries)
    }

    func bindingInput(for event: KeyInput) -> KeyInput {
        var input = event
        input.mods = remaps.apply(event.mods)
        return input
    }

    private mutating func assign(_ value: [UInt8]?) throws(Diagnostic.Issue) {
        guard let value else { throw .valueRequired }
        if value.isEmpty || value.elementsEqual("clear".utf8) {
            root = value.isEmpty ? .macOSDefaults : BindingTable()
            tables = [:]
            tableNames = []
            chainTable = nil
            return
        }

        var body = value[...]
        var target: [UInt8]?
        if let slash = body.firstIndex(where: { "/+>=".utf8.contains($0) }),
           slash != body.startIndex, body[slash] == UInt8(ascii: "/") {
            let name = Array(body[..<slash])
            body = body[(slash + 1)...]
            if tables[name] == nil { tableNames.append(name) }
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
