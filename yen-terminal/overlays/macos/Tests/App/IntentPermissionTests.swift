import AppIntents
import AppKit
import Testing
import YENKit
@testable import YEN

private func makeAutomationCommand(_ action: String) -> YEN.Command {
    let key = String(action.prefix { $0 != ":" })
    return key.withCString { key in
        action.withCString { action in
            YEN.Command(cValue: .init(action_key: key, action: action, title: action, description: action))
        }
    }
}

/// A window that reports itself as on the screen without appearing there.
private class VisibleWindow: NSWindow {
    override var isVisible: Bool { true }
    override var canBecomeKey: Bool { true }
}

/// A script's `perform action`, with its terminal already resolved.
private final class PerformActionCommand: NSScriptCommand {
    private let terminal: ScriptTerminal

    init(_ action: String, on terminal: ScriptTerminal, description: NSScriptCommandDescription) {
        self.terminal = terminal
        super.init(commandDescription: description)
        directParameter = action
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("not used") }

    override var evaluatedArguments: [String: Any]? { ["on": terminal] }
}

/// The menu bar icon, the wallpaper and the sidebar are windows of this kind.
private final class VisibleWindowWithoutKeyFocus: VisibleWindow {
    override var canBecomeKey: Bool { false }
}

@Suite(.serialized)
@MainActor
struct IntentPermissionTests {
    /// Runs `body` with one open terminal, under a `macos-shortcuts` value and with or without
    /// a current permission to read terminal details.
    private func withTerminal(
        policy: String,
        readAllowed: Bool = false,
        _ body: (YEN.SurfaceView) async throws -> Void
    ) async throws {
        let delegate = try #require(NSApp.delegate as? AppDelegate, "Expected AppDelegate-backed test host.")
        let config = delegate.yen.config
        let current = try #require(config.config)
        let original = try #require(yen_config_clone(current))
        defer { config.clone(config: original) }
        let key = IntentPermissionScope.read.permissionKey
        let storedPermission = UserDefaults.yen.data(forKey: key)
        defer { UserDefaults.yen.set(storedPermission, forKey: key) }
        UserDefaults.yen.removeObject(forKey: key)
        if readAllowed {
            PermissionRequest.storeResult(true, for: key, duration: .seconds(60))
        }

        var surfaceConfig = YEN.SurfaceConfiguration()
        surfaceConfig.command = "/bin/sleep 60"
        let controller = TerminalController(delegate.yen, withBaseConfig: surfaceConfig)
        defer { controller.window?.close() }
        _ = try #require(controller.window)
        let surface = try #require(controller.surfaceTree.first)
        surface.setTitle("secret-title")
        for _ in 0..<100 where surface.title != "secret-title" {
            try await Task.sleep(for: .milliseconds(20))
        }
        try #require(surface.title == "secret-title")
        surface.pwd = "/secret-folder"

        let policyConfig = try TemporaryConfig("macos-shortcuts = \(policy)")
        let policyHandle = try #require(policyConfig.config)
        config.clone(config: try #require(yen_config_clone(policyHandle)))
        try #require(config.macosShortcuts.rawValue == policy)
        try await body(surface)
    }

    /// Every answer Shortcuts can get about the terminals, the Find action's included.
    private func answers(about surface: YEN.SurfaceView) async throws -> [String: [TerminalEntity]] {
        let query = TerminalEntity.defaultQuery
        return [
            "by id": try await query.entities(for: [surface.id]),
            "by text": try await query.entities(matching: "secret"),
            "find": try await query.allEntities().filter { $0.id == surface.id },
            "suggested": try await query.suggestedEntities().filter { $0.id == surface.id },
        ]
    }

    /// Those answers and the ones of the Quick Terminal intent. It can hold panes from before the
    /// shortcut ran, open or restored.
    private func allAnswers(about surface: YEN.SurfaceView) async throws -> [String: [TerminalEntity]] {
        var all = try await answers(about: surface)
        all["quick terminal, open"] = await QuickTerminalIntent.entities(of: [surface], wasInitialized: true)
        all["quick terminal, restored"] = await QuickTerminalIntent.entities(of: [surface], wasInitialized: false)
        return all
    }

    @Test func deniedShortcutsLearnNothingFromAQuery() async throws {
        try await withTerminal(policy: "deny", readAllowed: true) { surface in
            for (question, entities) in try await answers(about: surface) {
                #expect(entities.isEmpty, "\(question)")
            }
        }
    }

    @Test func withoutReadPermissionShortcutsGetOnlyTheTitle() async throws {
        try await withTerminal(policy: "ask") { surface in
            // An intent asks for permission only after Shortcuts has resolved its terminal.
            for (question, entities) in try await allAnswers(about: surface) {
                let entity = try #require(entities.first, "\(question)")
                #expect(entity.id == surface.id)
                #expect(entity.title == "secret-title", "\(question)")
                #expect(entity.workingDirectory == nil, "\(question)")
                #expect(entity.pid == nil, "\(question)")
                #expect(entity.tty == nil, "\(question)")
                #expect(entity.screenshot == nil, "\(question)")
                #expect(entity.displayRepresentation.image == nil, "\(question)")
            }
        }
    }

    @Test(arguments: [("allow", false), ("ask", true)])
    func withReadPermissionShortcutsGetTheDetails(policy: String, readAllowed: Bool) async throws {
        try await withTerminal(policy: policy, readAllowed: readAllowed) { surface in
            for (question, entities) in try await allAnswers(about: surface) {
                let entity = try #require(entities.first, "\(question)")
                #expect(entity.title == "secret-title", "\(question)")
                #expect(entity.workingDirectory == "/secret-folder", "\(question)")
                #expect(entity.screenshot != nil, "\(question)")
            }
        }
    }

    @Test func detailsReadAfterPermissionComeFromTheTerminal() async throws {
        try await withTerminal(policy: "ask") { surface in
            let resolved = try await TerminalEntity.defaultQuery.entities(for: [surface.id]).first
            let intent = GetTerminalDetailsIntent()
            intent.terminal = try #require(resolved)
            PermissionRequest.storeResult(
                true, for: IntentPermissionScope.read.permissionKey, duration: .seconds(60)
            )
            intent.detail = .title
            #expect(try await intent.perform().value == "secret-title")
            intent.detail = .workingDirectory
            #expect(try await intent.perform().value == "/secret-folder")
        }
    }

    /// A closed Settings window and a hidden Quick Terminal are still windows of the app, and a
    /// question on one of them, or on a menu bar icon, never reaches the user.
    @Test func theQuestionIsASheetOnlyOnAWindowThatCanShowIt() {
        func plan(
            _ windows: [NSWindow],
            isActive: Bool = true,
            isHidden: Bool = false,
            isFrontmost: Bool = true
        ) -> IntentPermissionPromptPlan {
            resolveIntentPermissionPromptPlan(
                keyWindow: nil,
                mainWindow: nil,
                orderedWindows: windows,
                windows: windows,
                isActive: isActive,
                isHidden: isHidden,
                isFrontmost: isFrontmost
            )
        }
        let terminal = VisibleWindow()

        #expect(plan([NSWindow(), terminal]) == .init(presentation: .sheet, requiresActivation: false))
        for windows in [[], [NSWindow()], [VisibleWindowWithoutKeyFocus()]] {
            #expect(plan(windows) == .init(presentation: .appModal, requiresActivation: false), "\(windows)")
        }
        for background in [
            plan([terminal], isActive: false), plan([terminal], isHidden: true), plan([terminal], isFrontmost: false),
        ] {
            #expect(background == .init(presentation: .sheet, requiresActivation: true))
        }
    }

    /// One request with these answers. `activations` counts how often YEN came to the front, and
    /// `questions` holds the window of each question, nil for one of the whole app.
    private func request(
        _ policy: YEN.Config.MacShortcuts?,
        plan: IntentPermissionPromptPlan = .init(presentation: .appModal, requiresActivation: true),
        window: NSWindow? = nil,
        answer: Bool = true
    ) async -> (allowed: Bool, activations: Int, questions: [NSWindow?]) {
        var activations = 0
        var questions: [NSWindow?] = []
        let allowed = await requestIntentPermission(
            scope: .input,
            configResolver: { policy },
            planResolver: { plan },
            promptWindowResolver: { window },
            appPreparer: { activations += 1 },
            promptPresenter: { scope, window, completion in
                #expect(scope == .input)
                questions.append(window)
                completion(answer)
            }
        )
        return (allowed, activations, questions)
    }

    @Test func aRequestUnderAskIsAnsweredByTheUser() async {
        let window = NSWindow()
        let sheet = IntentPermissionPromptPlan(presentation: .sheet, requiresActivation: false)
        for answer in [true, false] {
            let onAWindow = await request(.ask, plan: sheet, window: window, answer: answer)
            #expect(onAWindow == (answer, 0, [window]))
        }
        // The window of the plan can be gone when the question comes.
        #expect(await request(.ask, plan: sheet, window: nil) == (true, 0, [nil]))
        #expect(await request(.ask, window: window) == (true, 1, [nil]))
    }

    @Test func aRequestUnderAllowOrDenyOrWithoutAConfigAsksNothing() async {
        #expect(await request(.allow, answer: false) == (true, 0, []))
        #expect(await request(.deny) == (false, 0, []))
        #expect(await request(nil) == (false, 0, []))
    }

    /// The permissions Shortcuts is asked for when it invokes `action`. Every request is refused,
    /// so the action never runs.
    private func scopesAsked(for action: String, on surface: YEN.SurfaceView) async -> [IntentPermissionScope] {
        let terminal = TerminalEntity(withoutDetailsOf: surface)
        let command = CommandEntity(
            makeAutomationCommand(action),
            for: terminal
        )
        var asked: [IntentPermissionScope] = []
        await #expect(throws: YENIntentError.self) {
            try await performAllowlistedControlAction(terminal: terminal, command: command) { scope in
                asked.append(scope)
                return false
            }
        }
        return asked
    }

    @Test func anActionAsksForThePermissionThatNamesWhatItDoes() async throws {
        let expected: [(String, IntentPermissionScope)] = [
            ("copy_to_clipboard:plain", .read),
            ("copy_title_to_clipboard", .read),
            ("copy_url_to_clipboard", .read),
            ("write_screen_file:copy,plain", .read),
            ("write_scrollback_file:open,vt", .read),
            ("write_selection_file:copy,html", .read),
            (" WRITE_SCREEN_FILE:COPY,PLAIN ", .read),
            ("paste_from_clipboard", .input),
            ("paste_from_selection", .input),
            ("write_screen_file:paste,plain", .input),
            ("text:ls\\n", .input),
            ("csi:A", .input),
            ("esc:b", .input),
            ("new_tab", .control),
            ("close_surface", .control),
            ("select_all", .control),
        ]
        try await withTerminal(policy: "ask") { surface in
            for (action, scope) in expected {
                #expect(await scopesAsked(for: action, on: surface) == [scope], "\(action)")
            }
        }
    }

    /// A `control` answer covers a new terminal, not a command typed into it or an environment
    /// that decides what its shell runs.
    @Test func newTerminalAsksForInputWhenItsCommandOrEnvironmentIsFilledIn() async throws {
        let cases: [(command: String?, environment: [String], scope: IntentPermissionScope)] = [
            ("true", [], .input),
            (nil, ["KEY=VALUE"], .input),
            (nil, [], .control),
            ("", [], .control),
        ]
        try await withTerminal(policy: "ask") { _ in
            for (command, environment, expected) in cases {
                // Only the expected permission is refused, in advance. So the intent fails when it
                // asks for that one, without a question on the screen or a new terminal.
                await withStoredAnswers([.control: expected != .control, .input: expected != .input]) {
                    let intent = NewTerminalIntent()
                    intent.command = command
                    intent.env = environment
                    await #expect(
                        throws: YENIntentError.permissionDenied,
                        "\(command ?? "no command") \(environment) asks for \(expected.rawValue)"
                    ) {
                        _ = try await intent.perform()
                    }
                }
            }
        }
    }

    /// Runs `body` with these answers to earlier questions, then puts the user's own back.
    private func withStoredAnswers(
        _ answers: [IntentPermissionScope: Bool],
        _ body: () async -> Void
    ) async {
        let stored = answers.keys.map { ($0.permissionKey, UserDefaults.yen.data(forKey: $0.permissionKey)) }
        defer { for (key, data) in stored { UserDefaults.yen.set(data, forKey: key) } }
        for (scope, answer) in answers {
            PermissionRequest.storeResult(answer, for: scope.permissionKey, duration: .seconds(60))
        }
        await body()
    }

    @Test func newTerminalDoesNothingUnderDenyWhateverWasAllowedBefore() async throws {
        try await withTerminal(policy: "deny") { _ in
            await withStoredAnswers([.control: true, .input: true]) {
                for command in ["true", nil] {
                    let intent = NewTerminalIntent()
                    intent.command = command
                    await #expect(throws: YENIntentError.permissionDenied) {
                        _ = try await intent.perform()
                    }
                }
            }
        }
    }

    @Test func noCopyOrPasteCommandPassesAsControl() async throws {
        let commands = try TemporaryConfig("").commandPaletteEntries.filter {
            $0.title.contains("Copy") || $0.title.contains("Paste")
        }
        #expect(commands.count > 20)
        try await withTerminal(policy: "ask") { surface in
            for command in commands {
                let asked = await scopesAsked(for: command.action, on: surface)
                #expect(asked == [.read] || asked == [.input], "\(command.action)")
            }
        }
    }

    /// `text:G` and `text:g` type different keys, so a request for one must not run the other.
    @Test func aRequestRunsOnlyTheCommandItNamesInFull() {
        let commands = [
            "new_tab", "goto_split:left", "goto_split:right", "text:G", "text:g",
            // YEN does not support this one.
            "toggle_window_decorations",
        ].map(makeAutomationCommand)
        let requests: [(String, runs: String?)] = [
            ("  NEW_TAB  ", "new_tab"),
            ("goto_split:right", "goto_split:right"),
            ("text:G", "text:G"),
            ("text:g", "text:g"),
            ("goto_split", nil),
            ("+new_tab", nil),
            ("", nil),
            ("toggle_window_decorations", nil),
        ]
        for (request, runs) in requests {
            #expect(resolveAutomationCommandIdentity(request, commands: commands)?.action == runs, "\(request)")
        }
    }

    #if DEBUG && YEN_VT_DEBUG
    @Test func allowedFocusIntentRejectsDeveloperPane() async throws {
        try await withTerminal(policy: "allow") { anchor in
            let owner = try #require(BaseTerminalController.controller(owning: anchor))
            let original = owner.surfaceTree
            let leaf = YEN.SurfaceView(physicalFont: Data([1])) { _, _, _, _ in nil }
            defer {
                owner.surfaceTree = original
                leaf.cancelDirect()
            }
            owner.surfaceTree = try original.inserting(view: leaf, at: anchor, direction: .right)
            let intent = FocusTerminalIntent()
            intent.terminal = TerminalEntity(withoutDetailsOf: leaf)
            try #require(intent.terminal.surfaceView === leaf)
            try #require(BaseTerminalController.controller(owning: leaf) === owner)
            await #expect(throws: YENIntentError.actionNotAllowed) {
                _ = try await intent.perform()
            }
        }
    }
    #endif

    /// A script and a shortcut run the palette commands that YEN supports, and nothing else.
    @Test func scriptsAndShortcutsRunOnlyTheSupportedPaletteCommands() async throws {
        let cases: [(action: String, runs: Bool)] = [
            ("scroll_to_top", true),
            (" SCROLL_TO_TOP ", true),
            // The palette lists these 2, and YEN does not support them.
            ("show_on_screen_keyboard", false),
            ("open_config:new_window", false),
            // A key can run this one, and the palette does not list it.
            ("ignore", false),
            // Names of `+` actions, which are no palette commands.
            ("show-config", false),
            ("crash-report", false),
            ("boo", false),
            ("+scroll_to_top", false),
            ("no_such_action", false),
            ("", false),
        ]
        let description = try #require(
            NSScriptSuiteRegistry.shared().commandDescription(
                withAppleEventClass: "Ghst".fourCharCode,
                andAppleEventCode: "PfAc".fourCharCode
            )
        )
        try await withTerminal(policy: "allow") { surface in
            let terminal = TerminalEntity(withoutDetailsOf: surface)
            for (action, runs) in cases {
                let script = PerformActionCommand(
                    action,
                    on: ScriptTerminal(surfaceView: surface),
                    description: description
                )
                let result = NSApp.handlePerformActionScriptCommand(script)
                #expect(result?.boolValue == (runs ? true : nil), "script: \(action)")
                #expect(script.scriptErrorNumber == (runs ? 0 : errAEEventFailed), "script: \(action)")
                #expect(
                    script.scriptErrorString == (runs ? nil : "This AppleScript action is not allowlisted in YEN."),
                    "script: \(action)"
                )

                let command = CommandEntity(
                    makeAutomationCommand(action),
                    for: terminal
                )
                let ran: Bool?
                do {
                    ran = try await performAllowlistedControlAction(terminal: terminal, command: command) { _ in true }
                } catch YENIntentError.actionNotAllowed {
                    ran = nil
                }
                #expect(ran == (runs ? true : nil), "shortcut: \(action)")
            }
        }
    }
}

struct CommandEntityIdentityTests {
    /// Shortcuts stores the text, and the action after the first colon has colons of its own.
    @Test func aStoredCommandNamesItsTerminalAndItsWholeAction() {
        let identity = CommandEntity.ID(terminalId: UUID(), actionIdentity: "goto_split:right")
        #expect(CommandEntity.ID(rawValue: identity.rawValue) == identity)
    }
}
