import CoreAudio
import Foundation
import Testing
@testable import YEN

struct DictationAudioDeviceTests {
    /// The caller falls back to the system default for a missing microphone too, but
    /// only `.unavailable` lets it tell the user why.
    @Test func aSavedChoiceIsTheDeviceOrIsMissing() {
        let builtIn = DictationAudioDevice(uid: "built-in", name: "MacBook Pro Microphone", objectID: 1)
        let external = DictationAudioDevice(uid: "usb-mic-01", name: "Shure MV7", objectID: 42)
        func selection(_ uid: String?, among devices: [DictationAudioDevice]) -> DictationAudioDeviceSelection {
            DictationAudioDeviceSelector.resolve(preferredUID: uid, available: devices)
        }

        #expect(selection(nil, among: [builtIn, external]) == .systemDefault)
        #expect(selection("usb-mic-01", among: [builtIn, external]) == .device(external))
        #expect(selection("usb-mic-01", among: [builtIn]) == .unavailable(uid: "usb-mic-01"))
    }

    @Test func theStoredChoiceIsAUIDAndNoneIsTheSystemDefault() throws {
        let suite = "com.yenchat.yen.tests.dictationAudioDevice"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defaults.removePersistentDomain(forName: suite)
        #expect(DictationAudioDeviceStore.selectedUID(defaults: defaults) == nil)

        for none in [nil, ""] {
            DictationAudioDeviceStore.setSelectedUID("usb-mic-01", defaults: defaults)
            #expect(DictationAudioDeviceStore.selectedUID(defaults: defaults) == "usb-mic-01")
            DictationAudioDeviceStore.setSelectedUID(none, defaults: defaults)
            #expect(DictationAudioDeviceStore.selectedUID(defaults: defaults) == nil)
        }
        defaults.set("", forKey: DictationAudioDeviceStore.selectedInputDeviceUIDPreferenceKey)
        #expect(DictationAudioDeviceStore.selectedUID(defaults: defaults) == nil)
    }

    /// The default input that the system names must be in the list, so a filter that
    /// drops every microphone fails here. A Mac without one has nothing to list.
    @Test func theListHoldsEveryMicrophoneOnce() throws {
        let defaultID = try DictationAudioDeviceResolver.defaultInputDeviceID()
        let devices = try DictationAudioDeviceResolver.inputDevices()

        #expect(devices.contains { $0.objectID == defaultID } == (defaultID != AudioObjectID(kAudioObjectUnknown)))
        #expect(devices.allSatisfy { !$0.uid.isEmpty && !$0.name.isEmpty })
        #expect(Set(devices.map(\.uid)).count == devices.count)
    }
}
