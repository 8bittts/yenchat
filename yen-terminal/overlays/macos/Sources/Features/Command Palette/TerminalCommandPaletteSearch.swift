import Foundation

/// Where a palette search result comes from. The palette searches its action
/// catalog only, so every result is an action.
enum TerminalCommandPaletteResultSource: String, Sendable {
    case action

    var rank: Int {
        switch self {
        case .action: 1
        }
    }

    var weight: Int {
        switch self {
        case .action: 80
        }
    }
}

struct TerminalCommandPaletteActionSearchDescriptor: Sendable {
    let id: String
    let title: String
    let subtitle: String?
    let description: String?
    let searchTags: [String]
    /// Breaks score ties in place of the title. Only the Hosts rows set it,
    /// to keep their shared order (`RemoteHostsPaletteRows.orderKey`).
    var orderKey: String? = nil
}

enum TerminalCommandPaletteExecutionTarget: Sendable {
    case action(id: String)
}

struct TerminalCommandPaletteSearchResult: Sendable {
    let source: TerminalCommandPaletteResultSource
    let score: Int
    let targetKey: String
    let previewKey: String
    let title: String
    let subtitle: String?
    let execution: TerminalCommandPaletteExecutionTarget
}

enum TerminalCommandPaletteSearchEngine {
    static func immediateResults(
        query: String,
        actions: [TerminalCommandPaletteActionSearchDescriptor]
    ) -> [TerminalCommandPaletteSearchResult] {
        let trimmedQuery = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedQuery.isEmpty else { return [] }
        return sortResults(
            TerminalCommandPaletteActionResults.actionResults(query: trimmedQuery.lowercased(), actions: actions)
        )
    }

    static func matchScore(query: String, text: String) -> Int {
        matchScore(query: query, normalizedText: text.lowercased())
    }

    static func matchScore(query: String, normalizedText normalized: String) -> Int {
        guard !normalized.isEmpty else { return 0 }
        if normalized == query {
            return 220
        }
        if normalized.hasPrefix(query) {
            return 170
        }
        if normalized.contains(query) {
            return 110
        }
        return 0
    }

    private static func sortResults(_ results: [TerminalCommandPaletteSearchResult]) -> [TerminalCommandPaletteSearchResult] {
        results.sorted { lhs, rhs in
            if lhs.score != rhs.score {
                return lhs.score > rhs.score
            }
            if lhs.source.rank != rhs.source.rank {
                return lhs.source.rank < rhs.source.rank
            }
            if lhs.targetKey != rhs.targetKey {
                return lhs.targetKey < rhs.targetKey
            }
            return lhs.previewKey < rhs.previewKey
        }
    }
}
