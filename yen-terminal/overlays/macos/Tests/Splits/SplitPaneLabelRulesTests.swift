import AppKit
import Testing
@testable import YEN

struct SplitPaneLabelRulesTests {
    @Test func meaningfulSurfaceTitleWins() {
        #expect(
            SplitPaneLabelRules.displayTitle(
                explicitLabel: nil,
                surfaceTitle: "backend-worker",
                workingDirectory: "/Users/dev/project"
            ) == "backend-worker"
        )
    }

    @Test func explicitLabelWinsEvenWhenItMatchesTheOldPlaceholder() {
        #expect(
            SplitPaneLabelRules.displayTitle(
                explicitLabel: "YEN",
                surfaceTitle: "backend-worker",
                workingDirectory: "/Users/dev/project"
            ) == "YEN"
        )
    }

    @Test func placeholderTitleFallsBackToWorkingDirectoryLeaf() {
        #expect(
            SplitPaneLabelRules.displayTitle(
                explicitLabel: nil,
                surfaceTitle: "YEN",
                workingDirectory: "/Users/dev/project"
            ) == "project"
        )
    }

    @Test func worktreeLabelOutranksTheSurfaceTitle() {
        #expect(
            SplitPaneLabelRules.displayTitle(
                explicitLabel: nil,
                worktreeLabel: "split-labels-7f3a",
                surfaceTitle: "backend-worker",
                workingDirectory: "/Users/dev/project"
            ) == "split-labels-7f3a"
        )
    }

    @Test func handTypedLabelOutranksTheWorktreeLabel() {
        #expect(
            SplitPaneLabelRules.displayTitle(
                explicitLabel: "tests",
                worktreeLabel: "split-labels-7f3a",
                surfaceTitle: "backend-worker",
                workingDirectory: "/Users/dev/project"
            ) == "tests"
        )
    }

    @Test func blankWorktreeLabelKeepsTheExistingFallbackChain() {
        #expect(
            SplitPaneLabelRules.displayTitle(
                explicitLabel: nil,
                worktreeLabel: "   ",
                surfaceTitle: "backend-worker",
                workingDirectory: "/Users/dev/project"
            ) == "backend-worker"
        )
    }

    @Test func placeholderTitleFallsBackToGenericLabelWithoutWorkingDirectory() {
        #expect(
            SplitPaneLabelRules.displayTitle(
                explicitLabel: nil,
                surfaceTitle: "YEN",
                workingDirectory: nil
            ) == "Terminal"
        )
    }

    @Test func headersRequireEnabledLabelsAndEnoughRoomInASplit() {
        let size = CGSize(width: 220, height: 120)
        #expect(SplitPaneLabelRules.isVisible(enabled: true, isSplit: true, availableSize: size))
        #expect(!SplitPaneLabelRules.isVisible(enabled: false, isSplit: true, availableSize: size))
        #expect(!SplitPaneLabelRules.isVisible(enabled: true, isSplit: false, availableSize: size))
        #expect(!SplitPaneLabelRules.isVisible(enabled: true, isSplit: true, availableSize: .init(width: 100, height: 120)))
        #expect(!SplitPaneLabelRules.isVisible(enabled: true, isSplit: true, availableSize: .init(width: 220, height: 60)))
    }

    @Test func paneIconsRecognizeForegroundToolsAndWrappedTitles() {
        #expect(PaneActivity.resolve(process: "nvim", title: "Codex") == .editor)
        #expect(PaneActivity.resolve(process: "node", title: "OpenAI Codex") == .codex)
        #expect(PaneActivity.resolve(process: "zmx", title: "✳ Claude Code") == .claude)
        #expect(PaneActivity.resolve(process: "zsh", title: "~/work/codex") == .terminal)
        #expect(PaneActivity.resolve(process: "git", title: "project") == .git)
    }

    @Test func paneActivityFallbackRunsOnlyForAVisibleLocalPaneInTheActiveApp() {
        #expect(PaneActivityRefresh.runsFallback(appActive: true, windowVisible: true, remote: false))
        #expect(!PaneActivityRefresh.runsFallback(appActive: false, windowVisible: true, remote: false))
        #expect(!PaneActivityRefresh.runsFallback(appActive: true, windowVisible: false, remote: false))
        #expect(!PaneActivityRefresh.runsFallback(appActive: true, windowVisible: true, remote: true))
    }

    @Test func paneActivityReadsStopAfterTheSettleReadsWithoutTheFallback() {
        var reads = 1
        while PaneActivityRefresh.delay(afterRead: reads - 1, fallback: false) != nil { reads += 1 }
        #expect(reads == 3)
    }

    @Test func paneActivityFallbackIsSlowerThanTheRetiredPoll() throws {
        let settle = PaneActivityRefresh.settleDelays.count
        let fallback = try #require(PaneActivityRefresh.delay(afterRead: settle, fallback: true))
        #expect(fallback > .seconds(2))
        #expect(PaneActivityRefresh.delay(afterRead: settle + 100, fallback: true) == fallback)
        #expect(PaneActivityRefresh.delay(afterRead: 0, fallback: true) == PaneActivityRefresh.delay(afterRead: 0, fallback: false))
    }

    @Test func opaqueHeadersMatchLightAndDarkPaneBackgrounds() {
        for pane in [NSColor(srgbRed: 0.15, green: 0.17, blue: 0.21, alpha: 1),
                     NSColor(srgbRed: 0.96, green: 0.94, blue: 0.90, alpha: 1)] {
            let header = SplitPaneLabelRules.headerBackgroundColor(backgroundColor: pane)
            #expect(header.usingColorSpace(.sRGB) == pane.usingColorSpace(.sRGB))
        }
    }

    @Test func transparentHeadersLetTheWindowBackgroundShowThrough() {
        let pane = NSColor(srgbRed: 0.15, green: 0.17, blue: 0.21, alpha: 1)
        for opacity in [0.0, 0.5, 1.0] {
            let header = SplitPaneLabelRules.headerBackgroundColor(backgroundColor: pane, opacity: opacity)
            #expect(header == pane.withAlphaComponent(opacity))
        }
    }

    @Test func foregroundRoleTracksBackgroundLuminance() {
        #expect(SplitPaneLabelRules.foregroundRole(backgroundColor: .white) == .dark)
        #expect(SplitPaneLabelRules.foregroundRole(backgroundColor: .black) == .light)
    }

    @Test func splitPaneLabelNormalizationTrimsAndClearsBlankValues() {
        #expect(YEN.SurfaceView.normalizedSplitPaneLabel("  Team Ops  ") == "Team Ops")
        #expect(YEN.SurfaceView.normalizedSplitPaneLabel("   ") == nil)
        #expect(YEN.SurfaceView.normalizedSplitPaneLabel(nil) == nil)
    }

    @Test func anOpenLabelEditKeepsTheHeaderInAZoomedOrSmallPane() {
        let small = CGSize(width: 100, height: 60)
        #expect(SplitPaneLabelRules.isVisible(enabled: true, isSplit: false, availableSize: small, isEditing: true))
        #expect(!SplitPaneLabelRules.isVisible(enabled: false, isSplit: true, availableSize: small, isEditing: true))
        #expect(!SplitPaneLabelRules.isVisible(enabled: true, isSplit: false, availableSize: small, isEditing: false))
    }

    @Test func labelEditStartsFromTheTypedLabelThenTheWorktreeName() {
        #expect(SplitPaneLabelEdit(currentLabel: "tests", automaticLabel: "wt-7f3a").initialDraft == "tests")
        #expect(SplitPaneLabelEdit(currentLabel: nil, automaticLabel: "wt-7f3a").initialDraft == "wt-7f3a")
        #expect(SplitPaneLabelEdit(currentLabel: nil, automaticLabel: nil).initialDraft == "")
    }

    @Test func committingALabelEditTrimsAndClearsBlankDrafts() {
        let edit = SplitPaneLabelEdit(currentLabel: "tests", automaticLabel: nil)
        #expect(edit.commit(draft: "  Team Ops  ") == .set("Team Ops"))
        #expect(edit.commit(draft: "   ") == .set(nil))
        #expect(edit.commit(draft: "") == .set(nil))
    }

    @Test func anUnchangedDraftNeverPinsTheWorktreeName() {
        #expect(SplitPaneLabelEdit(currentLabel: nil, automaticLabel: "wt-7f3a").commit(draft: "wt-7f3a") == .keep)
        #expect(SplitPaneLabelEdit(currentLabel: "tests", automaticLabel: nil).commit(draft: "tests") == .keep)
    }

    @Test func returnAndFocusLossCommitWhileEscapeCancels() {
        let cases: [(SplitPaneLabelEditEnd, SplitPaneLabelCommit)] = [
            (.commit, .set("api")),
            (.focusLoss, .set("api")),
            (.cancel, .keep),
        ]
        for (end, expected) in cases {
            var editor = SplitPaneLabelEditor()
            editor.begin(currentLabel: "tests", automaticLabel: nil)
            #expect(editor.isEditing)
            #expect(editor.end(end, draft: "api") == expected)
            #expect(!editor.isEditing)
        }
    }

    @Test func onlyTheFirstEndOfALabelEditCounts() {
        var editor = SplitPaneLabelEditor()
        editor.begin(currentLabel: "tests", automaticLabel: nil)
        #expect(editor.end(.cancel, draft: "api") == .keep)
        #expect(editor.end(.focusLoss, draft: "api") == .keep)
    }

    @Test func beginningAgainKeepsTheOpenEdit() {
        var editor = SplitPaneLabelEditor()
        editor.begin(currentLabel: "tests", automaticLabel: nil)
        editor.begin(currentLabel: "other", automaticLabel: nil)
        #expect(editor.edit?.initialDraft == "tests")
    }

    @Test func returnAndEscapeHandFocusToTheTerminalAtOnce() {
        #expect(SplitPaneLabelFocus.returnsFocusImmediately(after: .commit))
        #expect(SplitPaneLabelFocus.returnsFocusImmediately(after: .cancel))
        #expect(!SplitPaneLabelFocus.returnsFocusImmediately(after: .focusLoss))
    }

    @Test func theTerminalTakesFocusBackOnlyFromNoOneInParticular() {
        #expect(!SplitPaneLabelFocus.reclaimsFocus(from: .surface))
        #expect(!SplitPaneLabelFocus.reclaimsFocus(from: .textInput))
        #expect(SplitPaneLabelFocus.reclaimsFocus(from: .other))
    }

    @MainActor
    @Test func fieldEditorsAndTextFieldsCountAsTextInput() {
        let fieldEditor = NSTextView()
        fieldEditor.isFieldEditor = true
        #expect(SplitPaneLabelFocus.responder(fieldEditor) == .textInput)
        #expect(SplitPaneLabelFocus.responder(NSTextField()) == .textInput)
        #expect(SplitPaneLabelFocus.responder(NSTextView()) == .other)
        #expect(SplitPaneLabelFocus.responder(NSView()) == .other)
        #expect(SplitPaneLabelFocus.responder(nil) == .other)
    }

}
