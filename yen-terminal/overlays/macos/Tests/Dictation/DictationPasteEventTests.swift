import CoreGraphics
import Testing
@testable import YEN

struct DictationPasteEventTests {
    /// The hotkey is Option + Space, so Option can still be down when the paste is
    /// posted. The event must carry Command alone.
    @Test func thePasteIsCommandVPressedAndReleased() throws {
        let events = try #require(DictationPasteExecutor.makeSyntheticCommandVEvents(source: nil))
        #expect(events.keyDown.type == .keyDown)
        #expect(events.keyUp.type == .keyUp)
        for event in [events.keyDown, events.keyUp] {
            #expect(event.flags == .maskCommand)
            #expect(event.getIntegerValueField(.keyboardEventKeycode) == 0x09)
        }
    }
}
