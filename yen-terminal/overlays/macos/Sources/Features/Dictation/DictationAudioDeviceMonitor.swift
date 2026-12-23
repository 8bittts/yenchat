    import CoreAudio
    import Foundation
    import os

    /// Watches the Core Audio HAL for input-device changes.
    ///
    /// Two separate properties matter and they change independently:
    /// `kAudioHardwarePropertyDevices` fires when a microphone is plugged in or
    /// pulled out, and `kAudioHardwarePropertyDefaultInputDevice` fires when the
    /// system default moves — including when macOS silently reverts to the built-in
    /// microphone after a USB or Bluetooth device drops. The Settings picker needs
    /// both: one to keep its list current, the other to keep the "System Default" row
    /// honest about which device it actually resolves to.
    ///
    /// The HAL gets C functions and a number. Swift makes a new block at each call, so
    /// a listener that was added as a block can never be removed.
    final class DictationAudioDeviceMonitor {
        enum Change: Equatable, Sendable {
            /// A device appeared or disappeared.
            case deviceListChanged
            /// The system default input device moved.
            case defaultInputChanged
        }

        private static let listeners: [(selector: AudioObjectPropertySelector, proc: AudioObjectPropertyListenerProc)] = [
            (kAudioHardwarePropertyDevices, { _, _, _, token in report(.deviceListChanged, to: token) }),
            (kAudioHardwarePropertyDefaultInputDevice, { _, _, _, token in report(.defaultInputChanged, to: token) }),
        ]

        /// The running monitors. The HAL can call once more while a listener is removed,
        /// so it gets a key of this list and not a pointer to a monitor.
        private static let running = OSAllocatedUnfairLock(
            uncheckedState: (lastToken: 0, handlers: [Int: @MainActor (Change) -> Void]())
        )

        let onChange: @MainActor (Change) -> Void
        /// Has no lock: the owner calls `start` and `stop` on one thread, and the HAL's
        /// thread sees only the number.
        private var token: Int?

        var isRunning: Bool { token != nil }

        init(onChange: @escaping @MainActor (Change) -> Void) {
            self.onChange = onChange
        }

        deinit {
            stop()
        }

        /// Registers both listeners, or neither. A second call does nothing.
        @discardableResult
        func start() -> Bool {
            guard token == nil else { return true }
            let new = Self.running.withLockUnchecked { state in
                state.lastToken += 1
                state.handlers[state.lastToken] = onChange
                return state.lastToken
            }
            token = new
            let added = Self.listeners.allSatisfy { listener in
                var address = Self.address(of: listener.selector)
                return AudioObjectAddPropertyListener(
                    AudioObjectID(kAudioObjectSystemObject), &address, listener.proc, UnsafeMutableRawPointer(bitPattern: new)
                ) == noErr
            }
            if !added { stop() }
            return added
        }

        /// Unregisters both listeners. Safe to call when not running.
        func stop() {
            guard let token else { return }
            self.token = nil
            for listener in Self.listeners {
                var address = Self.address(of: listener.selector)
                AudioObjectRemovePropertyListener(
                    AudioObjectID(kAudioObjectSystemObject), &address, listener.proc, UnsafeMutableRawPointer(bitPattern: token)
                )
            }
            // The handler is released outside the lock: its release can end another monitor.
            _ = Self.running.withLockUnchecked { $0.handlers.removeValue(forKey: token) }
        }

        private static func report(_ change: Change, to token: UnsafeMutableRawPointer?) -> OSStatus {
            let token = Int(bitPattern: token)
            Task { @MainActor in running.withLockUnchecked { $0.handlers[token] }?(change) }
            return noErr
        }

        private static func address(of selector: AudioObjectPropertySelector) -> AudioObjectPropertyAddress {
            AudioObjectPropertyAddress(
                mSelector: selector,
                mScope: kAudioObjectPropertyScopeGlobal,
                mElement: kAudioObjectPropertyElementMain
            )
        }
    }
