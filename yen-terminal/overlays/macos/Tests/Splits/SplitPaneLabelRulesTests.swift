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

    @Test func paneActivityReadsEachPaneKindFromItsOwnSource() {
        #expect(PaneActivity.ForegroundSource.of(remote: true, session: false) == .remote)
        #expect(PaneActivity.ForegroundSource.of(remote: true, session: true) == .remote)
        #expect(PaneActivity.ForegroundSource.of(remote: false, session: true) == .session)
        #expect(PaneActivity.ForegroundSource.of(remote: false, session: false) == .surface)
    }

    @Test func sessionTTYRecordAcceptsOnlyADevTTYPath() {
        #expect(SessionForeground.innerTTYPath(fromRecord: "/dev/ttys002") == "/dev/ttys002")
        #expect(SessionForeground.innerTTYPath(fromRecord: "/dev/ttys002\n\n") == "/dev/ttys002")
        for record in ["", "/dev/null", "/etc/passwd", "/dev/tty/../disk0", "/dev/ttys0 2",
                       "/dev/ttys002\r\n", " /dev/ttys002", "/dev/tty" + String(repeating: "a", count: 300)] {
            #expect(SessionForeground.innerTTYPath(fromRecord: record) == nil, "\(record.debugDescription)")
        }
    }

    /// A session pty whose foreground group is not its session leader, as when
    /// the shell inside a zmx session runs a program. Perl starts a session on
    /// the pty, puts a first child in its own foreground group as `sleep`,
    /// leaves a second `sleep` in its own background group, and becomes `tail`;
    /// the foreground child is neither the oldest nor the newest process there.
    @Test func sessionForegroundNamesTheProgramOnTheSessionPty() async throws {
        var primary: Int32 = -1
        var secondary: Int32 = -1
        var name = [CChar](repeating: 0, count: 128)
        try #require(openpty(&primary, &secondary, &name, nil, nil) == 0)
        defer {
            close(primary)
            close(secondary)
        }
        let ttyPath = name.withUnsafeBufferPointer { String(cString: $0.baseAddress!) }
        let script = "use POSIX; POSIX::setsid() or die; open(my $t, '+<', $ARGV[0]) or die; "
            + "ioctl($t, \(TIOCSCTTY), 0) or die; my $p = fork; "
            + "if ($p == 0) { setpgid(0, 0); exec '/bin/sleep', '10' } "
            + "setpgid($p, $p); POSIX::tcsetpgrp(fileno($t), $p) or die; "
            + "if (fork == 0) { exec '/bin/sleep', '10' } exec '/usr/bin/tail', '-f', '/dev/null'"
        let argv: [UnsafeMutablePointer<CChar>?] = [
            strdup("/usr/bin/perl"), strdup("-e"), strdup(script), strdup(ttyPath), nil,
        ]
        defer { argv.forEach { free($0) } }
        var child: pid_t = 0
        try #require(posix_spawn(&child, "/usr/bin/perl", nil, nil, argv, nil) == 0)
        var group: pid_t?
        defer {
            kill(-child, SIGKILL)
            if let group, group > 1 { kill(-group, SIGKILL) }
            var status: Int32 = 0
            waitpid(child, &status, 0)
        }

        var status = stat()
        try #require(stat(ttyPath, &status) == 0)
        for _ in 0..<300 {
            group = SessionForeground.foregroundProcessGroup(ofTTY: status.st_rdev)
            if let group, group != child, PaneActivity.processName(pid: group) == "sleep",
               PaneActivity.processName(pid: child) == "tail" { break }
            try await Task.sleep(for: .milliseconds(10))
        }
        let foreground = try #require(group)
        #expect(foreground != child)
        #expect(PaneActivity.processName(pid: foreground) == "sleep")
        #expect(PaneActivity.processName(pid: child) == "tail")

        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let paneID = UUID()
        let record = PersistentSessions.ttyRecordPath(for: paneID, socketDirectory: directory.path)
        #expect(SessionForeground.processName(paneID: paneID, socketDirectory: directory.path) == nil)
        try "/dev/null".write(toFile: record, atomically: true, encoding: .utf8)
        #expect(SessionForeground.processName(paneID: paneID, socketDirectory: directory.path) == nil)
        try ttyPath.write(toFile: record, atomically: true, encoding: .utf8)
        #expect(SessionForeground.processName(paneID: paneID, socketDirectory: directory.path) == "sleep")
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
