import AppKit
import AppIntents

struct QuickTerminalIntent: AppIntent {
    static var title: LocalizedStringResource = "Open the Quick Terminal"
    static var description = IntentDescription("Open the Quick Terminal. If it is already open, then do nothing.")

    static var supportedModes: IntentModes = .background

    @MainActor
    func perform() async throws -> some IntentResult & ReturnsValue<[TerminalEntity]> {
        guard await requestIntentPermission() else {
            throw YENIntentError.permissionDenied
        }

        guard let delegate = NSApp.delegate as? AppDelegate else {
            throw YENIntentError.appUnavailable
        }

        let wasInitialized = delegate.quickControllerInitialized

        // This is safe to call even if it is already shown.
        let c = delegate.quickController

        c.animateIn()

        return .result(value: await Self.entities(
            of: c.surfaceTree.root?.leaves() ?? [],
            wasInitialized: wasInitialized
        ))
    }

    /// The panes can be older than this intent, open or restored, so they follow the query rule.
    @MainActor
    static func entities(of views: [YEN.SurfaceView], wasInitialized: Bool) async -> [TerminalEntity] {
        var terminals: [TerminalEntity] = []
        for view in views {
            let entity = wasInitialized ? TerminalEntity(view) : await TerminalEntity(view: view)
            let readAllowed = currentTerminalQueryAccess() == .details
            terminals.append(readAllowed ? entity : TerminalEntity(withoutDetailsOf: view))
        }
        return terminals
    }
}
