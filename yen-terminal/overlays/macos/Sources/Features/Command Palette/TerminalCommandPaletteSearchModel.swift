import Foundation

/// The palette's query and its matches. A non-empty query matches the action
/// catalog only, on the main actor, as the user types: the palette reads no
/// file and starts no background search.
@MainActor
final class TerminalCommandPaletteSearchModel: ObservableObject {
    @Published var query = ""
    @Published private(set) var results: [TerminalCommandPaletteSearchResult] = []

    private var actions: [TerminalCommandPaletteActionSearchDescriptor] = []

    func refreshContext(actions: [TerminalCommandPaletteActionSearchDescriptor]) {
        self.actions = actions
        search()
    }

    func queryDidChange(to newValue: String) {
        if query != newValue {
            query = newValue
        }
        search()
    }

    func resetSession() {
        query = ""
        results = []
    }

    private func search() {
        results = TerminalCommandPaletteSearchEngine.immediateResults(query: query, actions: actions)
    }
}
