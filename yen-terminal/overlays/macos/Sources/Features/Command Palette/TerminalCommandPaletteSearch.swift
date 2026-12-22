import Foundation

/// Ranks the palette's actions for a query. The palette searches its action
/// catalog only, in memory: it reads no file and starts no background search.
enum TerminalCommandPaletteSearchEngine {
    typealias Action = TerminalCommandPaletteView.PaletteActionDescriptor

    /// The actions that match a lowercased query, best first.
    static func matches(query: String, actions: [Action]) -> [Action] {
        actions
            .map { (action: $0, score: score(query: query, action: $0)) }
            .filter { $0.score > 0 }
            .sorted { lhs, rhs in
                if lhs.score != rhs.score { return lhs.score > rhs.score }
                return sortKey(lhs.action) < sortKey(rhs.action)
            }
            .map(\.action)
    }

    /// An exact match in any text beats a prefix, and a prefix beats a contained match.
    private static func score(query: String, action: Action) -> Int {
        let texts = [action.title, action.subtitle, action.description].compactMap { $0 } + action.searchTags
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
