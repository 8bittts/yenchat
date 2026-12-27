/// The `+actions` of the app's executable, such as `yen +list-colors`.
public enum CLIAction {
    /// The exit status, or nil when the arguments name no action and the app must start.
    public static func run(_: CLISystem) -> Int32? { nil }
}
