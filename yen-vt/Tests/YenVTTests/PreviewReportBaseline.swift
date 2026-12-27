@testable import YenVT

// Test-only reproduction of preview, real cursor mutation, then retrospective reports.
extension BindingSequence {
    mutating func dispatch(
        _ event: KeyInput,
        perform: (BindingDeclaration.Action, inout Self) -> BindingResolution.Result
    ) throws(BindingResolution.Error) -> BindingResolution {
        guard case .leaf(let leaf) = lookup(event) else { return try resolve(event) }
        let reports = leaf.actions.map { perform($0, &self) }
        return try resolve(event, results: reports)
    }
}
