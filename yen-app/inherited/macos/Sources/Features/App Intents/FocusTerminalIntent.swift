import AppKit
import AppIntents

struct FocusTerminalIntent: AppIntent {
    static var title: LocalizedStringResource = "Focus Terminal"
    static var description = IntentDescription("Move focus to an existing terminal.")

    @Parameter(
        title: "Terminal",
        description: "The terminal to focus.",
    )
    var terminal: TerminalEntity

    static var supportedModes: IntentModes = .background

    @MainActor
    func perform() async throws -> some IntentResult {
        guard await requestIntentPermission() else {
            throw YENIntentError.permissionDenied
        }

        guard let surfaceView = terminal.surfaceView else {
            throw YENIntentError.surfaceNotFound
        }

        #if DEBUG && YEN_VT_DEBUG
        guard !surfaceView.isDeveloperSplit else { throw YENIntentError.actionNotAllowed }
        #endif

        guard let controller = BaseTerminalController.controller(owning: surfaceView) else {
            return .result()
        }

        controller.focusSurface(surfaceView)
        return .result()
    }
}
