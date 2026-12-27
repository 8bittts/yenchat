extension HostPane {
    // MARK: Find bar

    /// Search for a text while it changes. An empty text ends the search. Answers false when none was running.
    @discardableResult
    public func search(_ needle: String) -> Bool { false }

    /// Show the next older match, or the next newer one. Answers false without a search.
    public func selectMatch(next: Bool) -> Bool { false }
}
