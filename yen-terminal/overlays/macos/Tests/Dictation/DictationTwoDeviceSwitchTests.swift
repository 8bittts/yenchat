import AVFoundation
import CoreAudio
import Foundation
import Testing
@testable import YEN

/// The microphone picker with a second real input device.
///
/// On a Mac with one microphone, a bind to that microphone cannot fail, because
/// `setDeviceID` does nothing when the unit is already on it. A private aggregate
/// device is a Core Audio device with its own ID, UID and input stream, so the switch
/// is real. Only this process sees it, so it never shows in Sound settings.
@MainActor
struct DictationTwoDeviceSwitchTests {
    private static let aggregateUID = "com.yenchat.yen.tests.aggregate"

    private func makeAggregate(over subDeviceUID: String) throws -> AudioDeviceID {
        let description: [String: Any] = [
            kAudioAggregateDeviceNameKey: "YEN Test Aggregate",
            kAudioAggregateDeviceUIDKey: Self.aggregateUID,
            kAudioAggregateDeviceSubDeviceListKey: [[kAudioSubDeviceUIDKey: subDeviceUID]],
            kAudioAggregateDeviceIsPrivateKey: 1,
        ]
        var deviceID = AudioDeviceID(0)
        try #require(AudioHardwareCreateAggregateDevice(description as CFDictionary, &deviceID) == noErr)
        return deviceID
    }

    /// The new device reaches the list of this process only after the HAL reports it.
    private func aggregateDevice() async throws -> DictationAudioDevice {
        for _ in 0..<100 {
            if let device = try DictationAudioDeviceResolver.inputDevices().first(where: { $0.uid == Self.aggregateUID }) {
                return device
            }
            try await Task.sleep(for: .milliseconds(50))
        }
        return try #require(nil, "The aggregate device never became visible to this process")
    }

    /// The recorded device is the chosen one, there and back on one engine, and its
    /// format is usable at once, because the recognizers refuse a rate of zero.
    @Test(.enabled(if: DictationTestPermissions.microphoneGranted, "Microphone not granted; engine binding needs it and prompting would block the run"))
    func bindingSwitchesBetweenTwoDistinctDevices() async throws {
        let builtIn = try #require(DictationAudioDeviceResolver.inputDevices().first, "No input device to aggregate")
        let aggregateID = try makeAggregate(over: builtIn.uid)
        defer { AudioHardwareDestroyAggregateDevice(aggregateID) }
        let aggregate = try await aggregateDevice()
        try #require(aggregate.objectID != builtIn.objectID)

        let suite = "com.yenchat.yen.tests.twoDevice"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defaults.removePersistentDomain(forName: suite)
        let engine = AVAudioEngine()
        for device in [aggregate, builtIn] {
            DictationAudioDeviceStore.setSelectedUID(device.uid, defaults: defaults)
            let binding = DictationInputDeviceBinder.apply(to: engine, defaults: defaults)
            #expect(binding == DictationInputDeviceBinding(deviceName: device.name, fallbackReason: nil, followsSystemDefault: false))
            #expect(DictationInputDeviceBinder.boundDeviceID(of: engine) == device.objectID)
            #expect(DictationMicrophone.captureFormat(of: engine).sampleRate > 0)
        }
    }
}
