/// Keeps the bytes that each file gave the reader, so the values come from the same read of the disk.
final class ConfigurationRecording {
    private struct Input {
        let path: [UInt8]
        let isTheme: Bool
        var chunks: [[UInt8]] = []
        var failure: (any Error)?
    }

    private let roots: Set<[UInt8]>
    private var inputs: [Input] = []

    init(roots: [[UInt8]]) { self.roots = Set(roots) }

    /// Pass this in place of the function that opens a file.
    func open(
        _ path: [UInt8], isTheme: Bool = false, with open: ConfigurationTheme.Open = ConfigurationInput.open
    ) -> Result<ConfigurationTraversal.Reader, ConfigurationTraversal.Failure> {
        open(path).map { read in
            let index = inputs.count
            inputs.append(.init(path: path, isTheme: isTheme))
            return { [self] in
                do {
                    let chunk = try read()
                    if let chunk { inputs[index].chunks.append(chunk) }
                    return chunk
                } catch {
                    inputs[index].failure = error
                    throw error
                }
            }
        }
    }

    /// The engine loads the theme into an empty configuration, then applies the user's files after it.
    var steps: [ConfigurationValues.Step] {
        inputs.filter(\.isTheme).flatMap(steps(of:)) + inputs.filter { !$0.isTheme }.flatMap(steps(of:))
    }

    private func steps(of input: Input) -> [ConfigurationValues.Step] {
        var chunks = input.chunks[...]
        var steps: [ConfigurationValues.Step] = []
        _ = ConfigurationScanner.scan(source: ConfigurationTraversal.label(input.path), stripBOM: !input.isTheme) {
            if let failure = input.failure, chunks.isEmpty { throw failure }
            return chunks.popFirst()
        } emit: { steps.append(.token($0)) }
        // The engine refuses an empty root file before it resolves any path.
        let refused = input.chunks.isEmpty && roots.contains(input.path)
        if !input.isTheme && !refused {
            let slash = input.path.lastIndex(of: UInt8(ascii: "/")) ?? 0
            steps.append(.end(folder: Array(input.path[..<max(slash, 1)])))
        }
        return steps
    }
}
