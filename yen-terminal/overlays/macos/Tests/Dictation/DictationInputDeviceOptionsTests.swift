import CoreAudio
import Testing
@testable import YEN

struct DictationInputDeviceOptionsTests {
    private let builtIn = DictationAudioDevice(uid: "BuiltInMicrophoneDevice", name: "MacBook Pro Microphone", objectID: 71)
    private let external = DictationAudioDevice(uid: "usb-mic-01", name: "Shure MV7", objectID: 42)

    private func rows(
        _ devices: [DictationAudioDevice],
        selected: String? = nil,
        defaultName: String? = nil
    ) -> [DictationInputDeviceOption] {
        DictationInputDeviceOptionsBuilder.makeOptions(devices: devices, selectedUID: selected, defaultDeviceName: defaultName)
    }

    private func row(_ uid: String, _ name: String, missing: Bool = false) -> DictationInputDeviceOption {
        DictationInputDeviceOption(identifier: uid, displayName: name, isDisconnected: missing)
    }

    @Test func theDefaultComesFirstAndNamesTheMicrophoneItMeans() {
        let connected = [row("usb-mic-01", "Shure MV7"), row("BuiltInMicrophoneDevice", "MacBook Pro Microphone")]
        #expect(rows([external, builtIn]) == [row("", "System Default")] + connected)
        #expect(rows([external, builtIn], defaultName: "MacBook Pro Microphone")
            == [row("", "System Default (MacBook Pro Microphone)")] + connected)
        #expect(rows([], defaultName: "") == [row("", "System Default")])
    }

    /// Without its own row, a microphone that is unplugged would show as System Default.
    @Test func onlyAMissingChoiceGetsARowOfItsOwn() {
        #expect(rows([builtIn], selected: "usb-mic-01")
            == rows([builtIn]) + [row("usb-mic-01", "usb-mic-01 (not connected)", missing: true)])
        #expect(rows([builtIn, external], selected: "usb-mic-01") == rows([builtIn, external]))
        #expect(rows([builtIn], selected: "") == rows([builtIn]))
    }

    @Test func thePickerSelectsTheSavedChoice() {
        #expect(DictationInputDeviceOptionsBuilder.selectedIdentifier(for: nil) == "")
        #expect(DictationInputDeviceOptionsBuilder.selectedIdentifier(for: "") == "")
        #expect(DictationInputDeviceOptionsBuilder.selectedIdentifier(for: "usb-mic-01") == "usb-mic-01")
    }
}
