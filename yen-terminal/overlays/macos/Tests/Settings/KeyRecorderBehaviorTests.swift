import AppKit
import SwiftUI
import Testing
@testable import YEN

@MainActor
struct KeyRecorderBehaviorTests {
    private func keyDown(
        _ keyCode: UInt16, _ characters: String, _ modifiers: NSEvent.ModifierFlags = []
    ) throws -> NSEvent {
        try #require(NSEvent.keyEvent(
            with: .keyDown, location: .zero, modifierFlags: modifiers, timestamp: 0, windowNumber: 0, context: nil,
            characters: characters, charactersIgnoringModifiers: characters, isARepeat: false, keyCode: keyCode
        ))
    }

    @Test func theRecorderTakesShortcutsThatTheAppAndMacOSUse() throws {
        let recorder = KeyRecorderNSView()
        var captured: [String] = []
        recorder.onRecord = {
            captured.append($0.configString)
            return .recorded
        }

        for event in [
            try keyDown(12, "q", .command), try keyDown(13, "w", .command), try keyDown(126, "↑", [.command, .option]),
        ] {
            #expect(recorder.processKeyEventForTesting(event) == nil)
        }
        #expect(captured == ["super+q", "super+w", "alt+super+up"])
    }

    @Test func theRecorderSaysWhyItRefusesAKey() throws {
        for (event, rejection, announcement) in [
            (try keyDown(0, "a"), KeyRecorderRejection.missingRequiredModifier,
             "Add Command, Control, or Option to record a shortcut."),
            (try keyDown(255, "", .command), .unsupportedKey, "That key can't be recorded."),
        ] {
            let recorder = KeyRecorderNSView()
            var captured = 0
            var rejections: [KeyRecorderRejection] = []
            var announcements: [String] = []
            recorder.onRecord = { _ in
                captured += 1
                return .recorded
            }
            recorder.onReject = { rejections.append($0) }
            recorder.testAnnouncementHandler = { announcements.append($0) }

            #expect(recorder.processKeyEventForTesting(event) == nil)
            #expect(captured == 0)
            #expect(rejections == [rejection])
            #expect(announcements == [announcement])
        }
    }

    @Test func theRecorderAnnouncesThatItListensAndThatItsTimeEnded() {
        let recorder = KeyRecorderNSView()
        var announcements: [String] = []
        var cancelCount = 0
        recorder.testAnnouncementHandler = { announcements.append($0) }
        recorder.onCancel = { cancelCount += 1 }
        defer { recorder.stopMonitoring() }

        recorder.startMonitoring()
        #expect(recorder.isMonitoring)
        #expect(announcements == ["Listening for a new shortcut. Press Escape to cancel."])

        recorder.fireTimeoutForTesting()
        #expect(!recorder.isMonitoring)
        #expect(cancelCount == 1)
        #expect(announcements.dropFirst() == ["Shortcut recording timed out."])
    }

    /// Each key code with what it types alone and with its modifiers, then the name and the label it gets.
    @Test(arguments: [
        (12, "a", "a", "a", nil),
        (21, "'", "4", "apostrophe", "4"),
        (126, "↑", "↑", "up", nil),
        (18, nil, nil, "1", nil), (19, nil, nil, "2", nil), (20, nil, nil, "3", nil), (21, nil, nil, "4", nil),
        (23, nil, nil, "5", nil), (22, nil, nil, "6", nil), (26, nil, nil, "7", nil), (28, nil, nil, "8", nil),
        (25, nil, nil, "9", nil), (29, nil, nil, "0", nil),
    ] as [(UInt16, String?, String?, String, String?)])
    func aKeyIsNamedByWhatItTypes(
        _ keyCode: UInt16, _ alone: String?, _ typed: String?, _ key: String, _ label: String?
    ) {
        let descriptor = KeybindRegistry.keyDescriptor(
            forKeyCode: keyCode, translatedCharacters: alone, displayCharacters: typed
        )
        #expect(descriptor.key == key)
        #expect(descriptor.displayKey == label)
    }

    @Test func aShortcutShowsTheLabelOfItsKey() {
        let trigger = KeyTrigger(modifiers: KeyModifiers(cmd: true, shift: true), key: "apostrophe", displayKey: "4")
        #expect(trigger.displayString == "Cmd + Shift + 4")
    }

    @Test func aRefusedShortcutKeepsTheButtonRecordingAndShowsWhy() throws {
        var isRecording = true
        var invalidFeedbackCount = 0
        var captured: KeyTrigger?
        var rejections: [KeyRecorderRejection] = []
        let host = NSHostingView(rootView: KeyRecorderButton(
            isRecording: Binding(get: { isRecording }, set: { isRecording = $0 }),
            onRecord: {
                captured = $0
                return .rejected(.reservedFixedShortcut)
            },
            onReject: { rejections.append($0) },
            invalidRejectionDelayForTesting: 60,
            onInvalidRejectionForTesting: { invalidFeedbackCount += 1 }
        ))
        host.frame = NSRect(x: 0, y: 0, width: 180, height: 32)
        host.layoutSubtreeIfNeeded()
        drainMainRunLoop()
        let recorder = try #require(host.firstSubview(ofType: KeyRecorderNSView.self))
        var announcements: [String] = []
        recorder.testAnnouncementHandler = { announcements.append($0) }

        #expect(recorder.processKeyEventForTesting(try keyDown(38, "j", [.command, .shift])) == nil)
        drainMainRunLoop()

        #expect(captured?.configString == "shift+super+j")
        #expect(captured?.keyCode == 38)
        #expect(invalidFeedbackCount == 1)
        #expect(isRecording)
        #expect(rejections == [.reservedFixedShortcut])
        #expect(announcements == ["Reserved by YEN; kept for conflict checks."])
    }

    private func drainMainRunLoop() {
        RunLoop.main.run(until: Date().addingTimeInterval(0.02))
    }
}

private extension NSView {
    func firstSubview<T: NSView>(ofType type: T.Type) -> T? {
        (self as? T) ?? subviews.lazy.compactMap { $0.firstSubview(ofType: type) }.first
    }
}
