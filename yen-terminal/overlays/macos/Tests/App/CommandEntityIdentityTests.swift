import Foundation
import Testing
@testable import YEN

struct CommandEntityIdentityTests {
    /// Shortcuts stores the text, and the action after the first colon has colons of its own.
    @Test func aStoredCommandNamesItsTerminalAndItsWholeAction() {
        let identity = CommandEntity.ID(terminalId: UUID(), actionIdentity: "goto_split:right")
        #expect(CommandEntity.ID(rawValue: identity.rawValue) == identity)
    }
}
