import Foundation
import Synchronization

extension HostPane {
    // MARK: Find bar

    /// Search for a text while it changes. An empty text ends the search. Answers false when none was running.
    @discardableResult
    public func search(_ needle: String) -> Bool {
        guard let pane = needle.isEmpty ? pane : start() else { return false }
        // A long scan reports at each step, so only the newest count waits for a busy main thread.
        let newest = Mutex<SearchProgress?>(nil)
        return pane.find.find(needle) { [weak self] progress in
            let waiting = newest.withLock { last in
                defer { last = progress }
                return last != nil
            }
            guard !waiting else { return }
            DispatchQueue.main.async {
                guard let progress = newest.withLock({ $0.take() }) else { return }
                self?.delegate?.paneSent(.searchTotal(progress.total))
                self?.delegate?.paneSent(.searchSelected(progress.selected))
            }
        }
    }

    /// Show the next older match, or the next newer one. Answers false without a search.
    public func selectMatch(next: Bool) -> Bool { pane?.find.select(next: next) ?? false }
}
