import Foundation

extension HostPane {
    // MARK: Find bar

    /// Search for a text while it changes. An empty text ends the search. Answers false when none was running.
    @discardableResult
    public func search(_ needle: String) -> Bool {
        guard let pane = needle.isEmpty ? pane : start() else { return false }
        return pane.find.find(needle) { [weak self] progress in
            DispatchQueue.main.async {
                self?.delegate?.paneSent(.searchTotal(progress.total))
                self?.delegate?.paneSent(.searchSelected(progress.selected))
            }
        }
    }

    /// Show the next older match, or the next newer one. Answers false without a search.
    public func selectMatch(next: Bool) -> Bool { pane?.find.select(next: next) ?? false }
}
