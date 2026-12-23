import Testing
@testable import YEN

@MainActor
struct TerminalCommandPaletteSearchTests {
    @Test func jumpTitlePrefersTheOverrideThenTheTerminalTitleThenUntitled() {
        let title = TerminalCommandPaletteView.jumpDisplayTitle
        #expect(title("Session", "Pinned") == "Pinned")
        #expect(title("Session", nil) == "Session")
        #expect(title("Session", "") == "Session")
        #expect(title("", nil) == "Untitled")
    }

    @Test func nonEmptyQueryMatchesActionTitlesSubtitlesDescriptionsAndTags() {
        let actions = [
            descriptor(id: "a:title", title: "Verify Project"),
            descriptor(id: "a:subtitle", title: "One", subtitle: "verify the build"),
            descriptor(id: "a:description", title: "Two", description: "Run the verify step"),
            descriptor(id: "a:tag", title: "Three", searchTags: ["verify"]),
            descriptor(id: "a:none", title: "Four", subtitle: "Nothing here", searchTags: ["other"]),
        ]

        // An exact match of a text or a word of the title ranks above a prefix match, and a
        // prefix match above a contained match; of equal scores the title's comes first.
        #expect(matches("  Verify ", actions) == ["a:title", "a:tag", "a:subtitle", "a:description"])
    }

    /// Return runs the first row, so a row that shows the typed word comes before one
    /// that only has it as a hidden search word.
    @Test func aRowThatShowsTheWordComesBeforeAHiddenOne() {
        let actions = [
            descriptor(id: "layout", title: "Layout: Bottom Stack", searchTags: ["layout", "split", "workspace"]),
            descriptor(id: "scratchpad", title: "Toggle Scratchpad", searchTags: ["scratchpad", "notes", "panel"]),
            descriptor(id: "split", title: "Split Right", searchTags: ["new", "split", "right"]),
            descriptor(id: "zoom", title: "Zoom Pane", searchTags: ["toggle", "split", "zoom"]),
        ]

        #expect(matches("split", actions) == ["split", "layout", "zoom"])
        #expect(matches("pane", actions) == ["zoom", "scratchpad"])
        #expect(matches("workspace", actions) == ["layout"])
    }

    @Test func theWordsForATabOrWindowTitleFindTheTabRename() {
        let rename = descriptor(
            id: "terminal:rename-tab-title", title: "Rename Tab…", searchTags: TerminalCommandPaletteView.renameTabSearchTags
        )
        for query in ["tab title", "window title"] {
            #expect(matches(query, [rename]) == [rename.id], "\(query)")
        }
    }

    /// The ids of the actions the palette shows for a query, best first.
    private func matches(_ query: String, _ actions: [TerminalCommandPaletteView.PaletteActionDescriptor]) -> [String] {
        TerminalCommandPaletteView.rows(query: query, actions: actions)
            .map { TerminalCommandPaletteView.canonicalActionID(for: $0.id) }
    }

    private func descriptor(
        id: String,
        title: String,
        subtitle: String? = nil,
        description: String? = nil,
        searchTags: [String] = []
    ) -> TerminalCommandPaletteView.PaletteActionDescriptor {
        TerminalCommandPaletteView.PaletteActionDescriptor(
            id: id,
            title: title,
            subtitle: subtitle,
            description: description,
            symbols: nil,
            leadingIcon: nil,
            leadingColor: nil,
            badge: nil,
            emphasis: false,
            sortKey: nil,
            searchTags: searchTags
        ) {}
    }
}
