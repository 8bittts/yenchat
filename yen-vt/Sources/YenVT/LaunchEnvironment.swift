import Foundation

extension PaneConfiguration {
    /// Apply host defaults before user overrides. Shell integration derives
    /// YEN_VERSION from the host's semantic version.
    /// Pass the bundle's Resources/yen directory, or nil to use the engine's
    /// fallback terminal without replacing any caller-supplied paths.
    public func withTerminalEnvironment(resourcesDirectory: String?, terminalProgramVersion: String) -> Self {
        var result = self
        result.launch.environment["TERM_PROGRAM_VERSION"] = terminalProgramVersion
        result.launch.environment.removeValue(forKey: "VTE_VERSION")
        if let resourcesDirectory {
            let parent = (resourcesDirectory as NSString).deletingLastPathComponent
            result.launch.environment["YEN_RESOURCES_DIR"] = resourcesDirectory
            result.launch.environment["TERMINFO"] = (parent as NSString).appendingPathComponent("terminfo")
        } else {
            result.identity.terminfoName = "xterm-256color"
        }
        return result
    }
}
