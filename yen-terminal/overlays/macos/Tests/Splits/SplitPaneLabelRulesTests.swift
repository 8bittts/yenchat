import AppKit
import Testing
@testable import YEN

struct SplitPaneLabelRulesTests {
    @Test func aPaneIsNamedByItsLabelThenItsWorktreeThenItsTitleThenItsFolder() {
        // The engine titles a pane without a title "YEN".
        let cases: [(label: String?, worktree: String?, title: String, folder: String?, name: String)] = [
            ("tests", "split-labels-7f3a", "backend-worker", "/Users/dev/project", "tests"),
            ("YEN", nil, "backend-worker", "/Users/dev/project", "YEN"),
            (nil, "split-labels-7f3a", "backend-worker", "/Users/dev/project", "split-labels-7f3a"),
            (nil, "   ", "backend-worker", "/Users/dev/project", "backend-worker"),
            (nil, nil, "backend-worker", "/Users/dev/project", "backend-worker"),
            (nil, nil, "YEN", "/Users/dev/project", "project"),
            (nil, nil, "YEN", nil, "Terminal"),
        ]
        for pane in cases {
            #expect(
                SplitPaneLabelRules.displayTitle(
                    explicitLabel: pane.label,
                    worktreeLabel: pane.worktree,
                    surfaceTitle: pane.title,
                    workingDirectory: pane.folder
                ) == pane.name
            )
        }
    }

    /// An open label edit keeps the header, so the palette can rename a zoomed or small pane in place.
    @Test func aHeaderNeedsLabelsOnAndRoomInASplitOrAnOpenEdit() {
        func isVisible(
            enabled: Bool = true, isSplit: Bool = true, width: CGFloat = 220, height: CGFloat = 120, editing: Bool = false
        ) -> Bool {
            SplitPaneLabelRules.isVisible(
                enabled: enabled, isSplit: isSplit, availableSize: CGSize(width: width, height: height), isEditing: editing
            )
        }

        #expect(isVisible())
        #expect(!isVisible(enabled: false))
        #expect(!isVisible(isSplit: false))
        #expect(!isVisible(width: 100))
        #expect(!isVisible(height: 60))
        #expect(isVisible(isSplit: false, width: 100, height: 60, editing: true))
        #expect(!isVisible(enabled: false, editing: true))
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

    /// 2 more reads catch a command that has just started; after them only the fallback goes on.
    @Test func paneActivityIsReadTwiceMoreThenOnlyOnTheSlowFallback() throws {
        #expect((0...2).map { PaneActivityRefresh.delay(afterRead: $0, fallback: false) != nil } == [true, true, false])
        #expect(
            PaneActivityRefresh.delay(afterRead: 0, fallback: true)
                == PaneActivityRefresh.delay(afterRead: 0, fallback: false)
        )
        let slow = try #require(PaneActivityRefresh.delay(afterRead: 2, fallback: true))
        #expect(slow > .seconds(2))
        #expect(PaneActivityRefresh.delay(afterRead: 102, fallback: true) == slow)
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
        // zmx starts the program from a process that has the session's name as an argument.
        let paneID = UUID()
        let script = "use POSIX; if (my $c = fork) { waitpid($c, 0); exit } POSIX::setsid() or die; open(my $t, '+<', $ARGV[0]) or die; "
            + "ioctl($t, \(TIOCSCTTY), 0) or die; my $p = fork; "
            + "if ($p == 0) { setpgid(0, 0); exec '/bin/sleep', '60' } "
            + "setpgid($p, $p); POSIX::tcsetpgrp(fileno($t), $p) or die; "
            + "if (fork == 0) { exec '/bin/sleep', '60' } exec '/usr/bin/tail', '-f', '/dev/null'"
        let argv: [UnsafeMutablePointer<CChar>?] = [
            strdup("/usr/bin/perl"), strdup("-e"), strdup(script), strdup(ttyPath),
            strdup(PersistentSessions.sessionName(for: paneID)), nil,
        ]
        defer { argv.forEach { free($0) } }
        var helper: pid_t = 0
        try #require(posix_spawn(&helper, "/usr/bin/perl", nil, nil, argv, nil) == 0)
        var group: pid_t?
        var child: pid_t = 0
        defer {
            if child > 1 { kill(-child, SIGKILL) }
            if let group, group > 1 { kill(-group, SIGKILL) }
            kill(helper, SIGKILL)
            var status: Int32 = 0
            waitpid(helper, &status, 0)
        }

        var status = stat()
        try #require(stat(ttyPath, &status) == 0)
        for _ in 0..<2000 {
            group = SessionForeground.foregroundProcessGroup(ofTTY: status.st_rdev)
            if let group { child = getsid(group) }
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
        let record = PersistentSessions.ttyRecordPath(for: paneID, socketDirectory: directory.path)
        #expect(SessionForeground.processName(paneID: paneID, socketDirectory: directory.path) == nil)
        try "/dev/null".write(toFile: record, atomically: true, encoding: .utf8)
        #expect(SessionForeground.processName(paneID: paneID, socketDirectory: directory.path) == nil)
        try ttyPath.write(toFile: record, atomically: true, encoding: .utf8)
        #expect(SessionForeground.processName(paneID: paneID, socketDirectory: directory.path) == "sleep")

        // A record can outlive its session, and the system then gives the terminal to another session.
        let ended = UUID()
        let old = PersistentSessions.ttyRecordPath(for: ended, socketDirectory: directory.path)
        try ttyPath.write(toFile: old, atomically: true, encoding: .utf8)
        #expect(SessionForeground.processName(paneID: ended, socketDirectory: directory.path) == nil)
    }

    @Test func aHeaderKeepsTheWindowsOpacityAndItsTextReadsOnThePanesColor() {
        let pane = NSColor(srgbRed: 0.15, green: 0.17, blue: 0.21, alpha: 1)
        for opacity in [CGFloat(0), 0.5, 1] {
            let header = SplitPaneLabelRules.headerBackgroundColor(backgroundColor: pane, opacity: Double(opacity))
            #expect(header.alphaComponent == opacity)
            #expect(header.withAlphaComponent(1) == pane)
        }
        #expect(!SplitPaneLabelRules.textColor(backgroundColor: .white).isLightColor)
        #expect(SplitPaneLabelRules.textColor(backgroundColor: .black).isLightColor)
    }

    /// An unchanged draft keeps the label, so a click away never pins the worktree name as a typed one.
    @Test func aLabelEditStartsFromTheShownNameAndStoresOnlyAChange() {
        let cases: [(label: String?, worktree: String?, start: String, draft: String, result: SplitPaneLabelCommit)] = [
            ("tests", "wt-7f3a", "tests", "  Team Ops \n", .set("Team Ops")),
            ("tests", nil, "tests", " \n\t ", .set(nil)),
            ("tests", nil, "tests", "", .set(nil)),
            ("tests", nil, "tests", "tests", .keep),
            (nil, "wt-7f3a", "wt-7f3a", "wt-7f3a", .keep),
            (nil, nil, "", "", .keep),
        ]
        for edited in cases {
            let edit = SplitPaneLabelEdit(currentLabel: edited.label, automaticLabel: edited.worktree)
            #expect(edit.initialDraft == edited.start)
            #expect(edit.commit(draft: edited.draft) == edited.result, "draft \(edited.draft.debugDescription)")
        }
    }

    @Test func returnAndAClickAwayStoreALabelWhileEscapeKeepsTheOldOne() {
        let cases: [(end: SplitPaneLabelEditEnd, result: SplitPaneLabelCommit, terminalTakesFocus: Bool)] = [
            (.commit, .set("api"), true),
            (.focusLoss, .set("api"), false),
            (.cancel, .keep, true),
        ]
        for (end, result, terminalTakesFocus) in cases {
            var editor = SplitPaneLabelEditor()
            editor.begin(currentLabel: "tests", automaticLabel: nil)
            editor.begin(currentLabel: "other", automaticLabel: nil)
            #expect(editor.edit?.initialDraft == "tests", "Beginning again keeps the open edit")
            #expect(editor.end(end, draft: "api") == result, "\(end)")
            #expect(!editor.isEditing)
            #expect(editor.end(.focusLoss, draft: "api") == .keep, "Only the first end counts")
            #expect(SplitPaneLabelFocus.returnsFocusImmediately(after: end) == terminalTakesFocus, "\(end)")
        }
    }

    @MainActor
    @Test func theTerminalTakesFocusBackUnlessAnotherTerminalOrTextFieldHasIt() {
        let fieldEditor = NSTextView()
        fieldEditor.isFieldEditor = true
        let responders: [(NSResponder?, Bool)] = [
            (fieldEditor, false), (NSTextField(), false), (NSTextView(), true), (NSView(), true), (nil, true),
        ]
        for (responder, reclaims) in responders {
            #expect(SplitPaneLabelFocus.reclaimsFocus(from: SplitPaneLabelFocus.responder(responder)) == reclaims)
        }
        #expect(!SplitPaneLabelFocus.reclaimsFocus(from: .surface))
    }
}
