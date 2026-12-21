import Foundation
import Testing
@testable import YEN

struct TerminalCommandPaletteSearchTests {
    @Test func sharedPathNormalizationPreservesCallerInputRules() throws {
        let root = try makeTemporaryDirectory(prefix: "yen-path-policy-")
        defer { try? FileManager.default.removeItem(at: root) }
        let spaced = root.appendingPathComponent("with space ")
        try FileManager.default.createDirectory(at: spaced, withIntermediateDirectories: true)
        let link = root.appendingPathComponent("link")
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: spaced)
        #expect(LocalPathResolver.canonicalPath(link.path) == spaced.resolvingSymlinksInPath().path)
        #expect(TabSidebarController.trustedWorkingDirectory(from: spaced.path) == nil)
        #expect(TabSidebarController.trustedWorkingDirectory(from: ".") == nil)
        #expect(TabSidebarController.trustedWorkingDirectory(from: "  " + root.path + "  ") == root.resolvingSymlinksInPath().path)
        #expect(LocalPathResolver.canonicalPath(nil) == nil)
        #expect(LocalPathResolver.canonicalPath("") == nil)
        #expect(LocalPathResolver.canonicalPath(root.appendingPathComponent("missing").path) == nil)
    }

    @Test func nonEmptyQueryMatchesActionTitlesSubtitlesDescriptionsAndTags() {
        let actions = [
            descriptor(id: "a:title", title: "Verify Project"),
            descriptor(id: "a:subtitle", title: "One", subtitle: "verify the build"),
            descriptor(id: "a:description", title: "Two", description: "Run the verify step"),
            descriptor(id: "a:tag", title: "Three", searchTags: ["verify"]),
            descriptor(id: "a:none", title: "Four", subtitle: "Nothing here", searchTags: ["other"]),
        ]

        let results = TerminalCommandPaletteSearchEngine.immediateResults(query: "  Verify ", actions: actions)

        // An exact match ranks above a prefix match, and a prefix match above a
        // contained match; equal scores order by title.
        #expect(results.compactMap(actionID) == ["a:tag", "a:subtitle", "a:title", "a:description"])
        #expect(results.allSatisfy { $0.source == .action })
    }

    @Test func emptyQueryHasNoSearchResults() {
        let actions = [descriptor(id: "settings:open", title: "Settings")]

        #expect(TerminalCommandPaletteSearchEngine.immediateResults(query: "", actions: actions).isEmpty)
        #expect(TerminalCommandPaletteSearchEngine.immediateResults(query: "   ", actions: actions).isEmpty)
    }

    @Test func searchTieOrderingIsDeterministicByTarget() {
        let actions = [
            descriptor(id: "b", title: "Beta", searchTags: ["verify"]),
            descriptor(id: "a", title: "Alpha", searchTags: ["verify"]),
        ]

        let results = TerminalCommandPaletteSearchEngine.immediateResults(query: "verify", actions: actions)

        #expect(results.map(\.targetKey) == ["Alpha", "Beta"])
    }

    @MainActor
    @Test func searchModelReturnsOnlyActionMatches() async throws {
        let model = TerminalCommandPaletteSearchModel()
        model.refreshContext(actions: [
            descriptor(
                id: "workspace:rename-split-label",
                title: "Rename Split Label",
                subtitle: "Change the header title for the focused split pane",
                searchTags: ["split", "label", "rename"]
            ),
        ])

        model.queryDidChange(to: "split")

        #expect(model.results.compactMap(actionID) == ["workspace:rename-split-label"])

        // Nothing arrives later: the palette starts no background search.
        try await Task.sleep(nanoseconds: 400_000_000)

        #expect(model.results.map(\.source) == [.action])
        #expect(model.results.compactMap(actionID) == ["workspace:rename-split-label"])
    }

    @MainActor
    @Test func searchModelFindsTitleRenameActionsImmediately() {
        let model = TerminalCommandPaletteSearchModel()
        model.refreshContext(actions: [
            descriptor(
                id: "terminal:rename-terminal-title",
                title: "Rename Terminal Title",
                subtitle: "Change the active terminal title override",
                searchTags: ["terminal", "title", "rename"]
            ),
            descriptor(
                id: "terminal:rename-tab-title",
                title: "Rename Tab Title",
                subtitle: "Change the selected tab title override",
                searchTags: ["tab", "title", "rename"]
            ),
        ])

        model.queryDidChange(to: "tab title")

        let renameTabTitle = model.results.first { result in
            result.source == TerminalCommandPaletteResultSource.action &&
                result.title == "Rename Tab Title"
        }
        #expect(renameTabTitle != nil)
    }

    @MainActor
    @Test func searchModelRoutesWindowTitleQueriesToTabRenameAction() {
        let model = TerminalCommandPaletteSearchModel()
        model.refreshContext(actions: [
            descriptor(
                id: "terminal:rename-terminal-title",
                title: "Rename Terminal Title",
                subtitle: "Change the active terminal title override",
                searchTags: ["terminal", "title", "rename", "name"]
            ),
            descriptor(
                id: "terminal:rename-tab-title",
                title: "Rename Tab Title",
                subtitle: "Change the selected tab title override",
                searchTags: ["tab", "title", "rename", "window title", "name"]
            ),
        ])

        model.queryDidChange(to: "window title")

        #expect(model.results.first?.title == "Rename Tab Title")
        let renameTerminalTitle = model.results.first { result in
            result.source == TerminalCommandPaletteResultSource.action &&
                result.title == "Rename Terminal Title"
        }
        #expect(renameTerminalTitle == nil)
    }

    @MainActor
    @Test func singleCharacterQueryMatchesActions() {
        let model = TerminalCommandPaletteSearchModel()
        model.refreshContext(actions: [
            descriptor(id: "settings:open", title: "Settings", subtitle: "Open Settings", searchTags: ["settings", "preferences"]),
        ])

        model.queryDidChange(to: "s")

        #expect(model.results.compactMap(actionID) == ["settings:open"])
    }

    @MainActor
    @Test func searchModelRerunsTheQueryWhenTheCatalogChanges() {
        let model = TerminalCommandPaletteSearchModel()
        model.refreshContext(actions: [descriptor(id: "settings:open", title: "Settings")])
        model.queryDidChange(to: "hosts")
        #expect(model.results.isEmpty)

        model.refreshContext(actions: [
            descriptor(id: "settings:open", title: "Settings"),
            descriptor(id: "hosts:show", title: "Hosts", searchTags: ["hosts"]),
        ])

        #expect(model.results.compactMap(actionID) == ["hosts:show"])
    }

    @MainActor
    @Test func searchModelClearsResultsForEmptyQuery() {
        let model = TerminalCommandPaletteSearchModel()
        model.refreshContext(actions: [
            descriptor(id: "action:verify", title: "Verify Project", searchTags: ["verify"]),
        ])

        model.queryDidChange(to: "verify")
        #expect(!model.results.isEmpty)

        model.queryDidChange(to: "")

        #expect(model.results.isEmpty)
    }

    @MainActor
    @Test func searchModelResetSessionClearsQueryAndResults() {
        let model = TerminalCommandPaletteSearchModel()
        model.refreshContext(actions: [
            descriptor(id: "action:verify", title: "Verify Project", searchTags: ["verify"]),
        ])
        model.queryDidChange(to: "verify")
        #expect(!model.results.isEmpty)

        model.resetSession()

        #expect(model.query.isEmpty)
        #expect(model.results.isEmpty)
    }

    private func descriptor(
        id: String,
        title: String,
        subtitle: String? = nil,
        description: String? = nil,
        searchTags: [String] = []
    ) -> TerminalCommandPaletteActionSearchDescriptor {
        TerminalCommandPaletteActionSearchDescriptor(
            id: id,
            title: title,
            subtitle: subtitle,
            description: description,
            searchTags: searchTags
        )
    }

    private func actionID(_ result: TerminalCommandPaletteSearchResult) -> String? {
        switch result.execution {
        case .action(let id):
            return id
        }
    }

    private func makeTemporaryDirectory(prefix: String) throws -> URL {
        let directory = URL(fileURLWithPath: NSTemporaryDirectory(), isDirectory: true)
            .appendingPathComponent("\(prefix)\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        return directory
    }
}
