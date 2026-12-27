@testable import YenVT

/// Binding-stage effects only. Proceed leaves further processing to the caller.
struct BindingResolution: Equatable, Sendable {
    enum Effect: Sendable { case proceed, consumed, ignored, closed }
    enum Prefix: Sendable { case none, extend, flush, drop }
    enum Result: Sendable { case performed, unavailable, failed }
    enum Error: Swift.Error, Equatable { case resultCount, nonlocalBinding }

    let effect: Effect
    let performed: Bool?
    let prefix: Prefix

    init(_ effect: Effect, performed: Bool? = nil, prefix: Prefix = .none) {
        self.effect = effect
        self.performed = performed
        self.prefix = prefix
    }
}

// Controlled classification using only the archived lookup and the declared flags.
extension BindingSequence {
    mutating func resolve(
        _ event: KeyInput, results: [BindingResolution.Result] = []
    ) throws(BindingResolution.Error) -> BindingResolution {
        switch advance(event) {
        case .unbound: return .init(.proceed)
        case .prefix: return .init(.consumed, prefix: .extend)
        case .invalid(.flush): return .init(.proceed, prefix: .flush)
        case .invalid(.drop): return .init(.ignored, prefix: .drop)
        case .match(let leaf):
            return .init(leaf.flags.contains(.unconsumed) ? .proceed : .consumed, performed: true)
        }
    }
}
