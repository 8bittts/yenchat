import Foundation

/// Ranks the palette's actions for a query. The palette searches its action
/// catalog only, in memory: it reads no file and starts no background search.
enum TerminalCommandPaletteSearchEngine {
    typealias Action = TerminalCommandPaletteView.PaletteActionDescriptor

    /// The actions that match a lowercased query, best first. Of two that match as well,
    /// the one that shows the query in its title comes first.
    static func matches(query: String, actions: [Action]) -> [Action] {
        actions
            .map { (action: $0, score: score(query: query, action: $0), shown: $0.title.lowercased().contains(query)) }
            .filter { $0.score > 0 }
            .sorted { lhs, rhs in
                if lhs.score != rhs.score { return lhs.score > rhs.score }
                if lhs.shown != rhs.shown { return lhs.shown }
                return sortKey(lhs.action) < sortKey(rhs.action)
            }
            .map(\.action)
    }

    /// An exact match in any text beats a prefix, and a prefix beats a contained match.
    /// Each word of the title is such a text, as the hidden search words are.
    private static func score(query: String, action: Action) -> Int {
        let titleWords = action.title.components(separatedBy: .alphanumerics.inverted)
        let texts = [action.title, action.subtitle, action.description].compactMap { $0 } + titleWords + action.searchTags
        return texts.map { text in
            let text = text.lowercased()
            if text == query { return 3 }
            if text.hasPrefix(query) { return 2 }
            return text.contains(query) ? 1 : 0
        }.max() ?? 0
    }

    private static func sortKey(_ action: Action) -> (String, String) {
        (
            action.orderKey ?? action.title,
            action.subtitle ?? action.description ?? action.searchTags.joined(separator: ",")
        )
    }
}
