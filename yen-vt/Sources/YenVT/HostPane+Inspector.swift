extension HostPane {
    /// Nil before the start and after the end. The reads run on the terminal's own queue, so the caller does not wait
    /// behind output.
    public func inspectTerminal() async -> InspectorSnapshot? { await inspection { try $0.inspect() } }

    public func inspectPages() async -> InspectorPages? { await inspection { try $0.inspectPages() } }

    /// Also nil outside the region.
    public func inspectCell(_ region: InspectorRegion, x: Int, y: Int) async -> InspectorCell? {
        await inspection { try $0.inspectCell(region, x: x, y: y) }
    }

    private func inspection<T: Sendable>(_ read: @escaping @Sendable (TerminalCore) throws -> T?) async -> T? {
        guard !ended, let core = pane?.core else { return nil }
        return try? await withCheckedThrowingContinuation { done in
            core.queue.async { done.resume(with: Result { try read(core) }) }
        }
    }
}
