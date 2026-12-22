import Foundation
import Testing
@testable import YEN

@MainActor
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

        // An exact match ranks above a prefix match, and a prefix match above a
        // contained match; equal scores order by title.
        #expect(matches("  Verify ", actions) == ["a:tag", "a:subtitle", "a:title", "a:description"])
    }

    @Test func aPaneQueryFindsThePaneRename() {
        #expect(matches("split", [
            descriptor(
                id: "workspace:rename-split-label",
                title: "Rename Pane…",
                subtitle: "Name the focused pane in its header",
                searchTags: ["split", "label", "rename"]
            ),
        ]) == ["workspace:rename-split-label"])
    }

    @Test func aTabTitleQueryFindsTheTabRename() {
        #expect(matches("tab title", titleRenames).contains("terminal:rename-tab-title"))
    }

    @Test func aWindowTitleQueryFindsTheTabRenameOnly() {
        #expect(matches("window title", titleRenames) == ["terminal:rename-tab-title"])
    }

    @Test func singleCharacterQueryMatchesActions() {
        #expect(matches("s", [
            descriptor(id: "settings:open", title: "Settings", subtitle: "Open Settings", searchTags: ["settings", "preferences"]),
        ]) == ["settings:open"])
    }

    @Test func aQueryFindsAnActionThatJoinsTheCatalogLater() {
        let settings = descriptor(id: "settings:open", title: "Settings")
        #expect(matches("hosts", [settings]).isEmpty)
        #expect(matches("hosts", [settings, descriptor(id: "hosts:show", title: "Hosts", searchTags: ["hosts"])]) == ["hosts:show"])
    }

    private var titleRenames: [TerminalCommandPaletteView.PaletteActionDescriptor] {
        [
            descriptor(
                id: "terminal:rename-terminal-title",
                title: "Change Terminal Title…",
                subtitle: "Set the title the focused terminal shows in its tab",
                searchTags: ["terminal", "title", "rename", "name"]
            ),
            descriptor(
                id: "terminal:rename-tab-title",
                title: "Rename Tab…",
                subtitle: "Set the selected tab's title",
                searchTags: TerminalCommandPaletteView.renameTabSearchTags
            ),
        ]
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

    private func makeTemporaryDirectory(prefix: String) throws -> URL {
        let directory = URL(fileURLWithPath: NSTemporaryDirectory(), isDirectory: true)
            .appendingPathComponent("\(prefix)\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        return directory
    }
}
