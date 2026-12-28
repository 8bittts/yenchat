@testable import YenVT

extension ConfigurationTraversal {
    typealias TextResolver = (_ directory: String, _ relative: String) -> Result<String, Failure>

    /// Paths as text for tests whose files live in a dictionary.
    init(
        root: String, home: String? = nil, resolve: TextResolver = { _, _ in .failure(.missing) },
        open: (String) -> Result<Reader, Failure>
    ) {
        func text(_ path: [UInt8]) -> String { String(decoding: path, as: UTF8.self) }
        self.init(rootBytes: Array(root.utf8), homeBytes: home.map { Array($0.utf8) }, resolveRelative: { base, name in
            resolve(text(base), text(name)).map { Array($0.utf8) }
        }, open: { open(text($0)) })
    }
}
