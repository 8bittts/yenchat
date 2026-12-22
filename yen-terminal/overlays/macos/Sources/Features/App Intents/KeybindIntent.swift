import AppKit
import AppIntents

/// Takes an allowlisted `CommandEntity`; upstream takes any action as text.
struct KeybindIntent: AppIntent {
    static var title: LocalizedStringResource = "Invoke an Allowlisted Action"

    @Parameter(
        title: "Terminal",
        description: "The terminal to invoke the action on."
    )
    var terminal: TerminalEntity

    @Parameter(
        title: "Action",
        description: "Approved action sourced from YEN command catalogs.",
        optionsProvider: CommandQuery()
    )
    var command: CommandEntity

    static var supportedModes: IntentModes = [.background, .foreground]

    @MainActor
    func perform() async throws -> some IntentResult & ReturnsValue<Bool> {
        let performed = try await performAllowlistedControlAction(terminal: terminal, command: command)
        return .result(value: performed)
    }
}
