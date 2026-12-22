import Carbon.HIToolbox
import Cocoa

/// Detects Option + Space for dictation (hold to speak, release to transcribe).
final class DictationHotKey {
    static let shared = DictationHotKey()

    var onHotkeyDown: (() -> Void)?
    var onHotkeyUp: (() -> Void)?
    private(set) var isPressed = false
    /// The Space key that began a press belongs to the hotkey until it is up again,
    /// also when Option was released first.
    private var ownsSpace = false

    private let isSpaceDown: () -> Bool
    private let isSecureInputOn: () -> Bool
    private var eventTap: CFMachPort?
    private var runLoopSource: CFRunLoopSource?
    private var healthTimer: Timer?

    private static let spaceKeyCode: CGKeyCode = 0x31
    private static let healthCheckInterval: TimeInterval = 2

    init(
        isSpaceDown: @escaping () -> Bool = {
            CGEventSource.keyState(.combinedSessionState, key: DictationHotKey.spaceKeyCode)
        },
        isSecureInputOn: @escaping () -> Bool = IsSecureEventInputEnabled
    ) {
        self.isSpaceDown = isSpaceDown
        self.isSecureInputOn = isSecureInputOn
    }

    deinit {
        stop()
    }

    /// Starts the event tap now, or as soon as the user grants Accessibility.
    func start() {
        if healthTimer == nil {
            let timer = Timer(timeInterval: Self.healthCheckInterval, repeats: true) { [weak self] _ in
                guard let self else { return }
                checkTap()
                if isPressed, isSecureInputOn() { endPressIfKeyUpWasLost() }
            }
            timer.tolerance = 0.25
            // Common mode, so the checks keep running during tracking loops.
            RunLoop.main.add(timer, forMode: .common)
            healthTimer = timer
        }
        checkTap()
    }

    /// Stop listening for the hotkey. A press held at this moment ends here, so the
    /// next `start()` begins released.
    func stop() {
        healthTimer?.invalidate()
        healthTimer = nil
        isPressed = false
        ownsSpace = false
        stopTapResources()
    }

    /// Creates the tap when there is none, and replaces one that macOS ended.
    private func checkTap() {
        guard AXIsProcessTrusted() else {
            if eventTap != nil {
                print("DictationHotKey: Accessibility permission lost, stopping event tap")
                stopTapResources()
            }
            endPress(reason: "accessibility-trust-loss")
            return
        }
        if let eventTap {
            if CFMachPortIsValid(eventTap), CGEvent.tapIsEnabled(tap: eventTap) { return }
            print("DictationHotKey: rebuilding event tap")
            stopTapResources()
        }
        createTap()
    }

    private func createTap() {
        let events: [CGEventType] = [.keyDown, .keyUp, .flagsChanged]
        guard let tap = CGEvent.tapCreate(
            tap: .cgSessionEventTap,
            place: .headInsertEventTap,
            options: .defaultTap,
            eventsOfInterest: events.reduce(0) { $0 | 1 << $1.rawValue },
            callback: { _, type, event, refcon in
                guard let refcon else { return Unmanaged.passUnretained(event) }
                let hotKey = Unmanaged<DictationHotKey>.fromOpaque(refcon).takeUnretainedValue()
                return hotKey.consumes(type, event) ? nil : Unmanaged.passUnretained(event)
            },
            userInfo: Unmanaged.passUnretained(self).toOpaque()
        ) else {
            print("DictationHotKey: failed to create event tap")
            return
        }
        eventTap = tap
        runLoopSource = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0)
        CFRunLoopAddSource(CFRunLoopGetMain(), runLoopSource, .commonModes)
        CGEvent.tapEnable(tap: tap, enable: true)
        endPressIfKeyUpWasLost()
    }

    private func stopTapResources() {
        if let tap = eventTap {
            CGEvent.tapEnable(tap: tap, enable: false)
            CFMachPortInvalidate(tap)
        }
        if let source = runLoopSource {
            CFRunLoopRemoveSource(CFRunLoopGetMain(), source, .commonModes)
        }
        eventTap = nil
        runLoopSource = nil
    }

    /// Whether the event is the hotkey's, so the focused app must not get it.
    func consumes(_ type: CGEventType, _ event: CGEvent) -> Bool {
        let modifiers = event.flags.intersection([.maskAlternate, .maskCommand, .maskControl, .maskShift])
        let isSpace = CGKeyCode(event.getIntegerValueField(.keyboardEventKeycode)) == Self.spaceKeyCode

        switch type {
        case .tapDisabledByTimeout, .tapDisabledByUserInput:
            if let eventTap { CGEvent.tapEnable(tap: eventTap, enable: true) }
            checkTap()
            endPressIfKeyUpWasLost()
        case .flagsChanged where modifiers != .maskAlternate:
            endPress(reason: "modifier-flags-changed")
        case .keyDown where isSpace && modifiers == .maskAlternate:
            ownsSpace = true
            beginPress()
            return true
        case .keyDown where isSpace:
            // A new press proves that the tap missed the key-up of the last one.
            if event.getIntegerValueField(.keyboardEventAutorepeat) == 0 { ownsSpace = false }
            return ownsSpace
        case .keyUp where isSpace:
            defer { ownsSpace = false }
            endPress(reason: "space-key-up")
            return ownsSpace
        default:
            break
        }
        return false
    }

    private func beginPress() {
        guard !isPressed else { return }
        isPressed = true
        DispatchQueue.main.async {
            self.onHotkeyDown?()
        }
    }

    /// The tap gets no event while macOS has it turned off, so Space can be up already.
    /// While Secure Input is on it gets none at all, so the release never comes.
    func endPressIfKeyUpWasLost() {
        if isPressed, isSecureInputOn() || !isSpaceDown() { endPress(reason: "key-up-lost") }
    }

    private func endPress(reason: String) {
        guard isPressed else { return }
        print("DictationHotKey: hotkey released (\(reason))")
        isPressed = false
        DispatchQueue.main.async {
            self.onHotkeyUp?()
        }
    }
}
