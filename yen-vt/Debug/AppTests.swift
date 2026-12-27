import AppKit
import Testing
@testable import YEN
import YENKit

// Runs the app's direct pane tests with the app's own delegate and without launching the app:
// no window reaches the screen and the process never activates.
setvbuf(stdout, nil, _IOLBF, 0)
precondition(yen_init(1, CommandLine.unsafeArgv) == 0, "yen_init failed")
NSApplication.shared.setActivationPolicy(.prohibited)
let delegate = AppDelegate()
NSApp.delegate = delegate
Task { @MainActor in
    exit(await Testing.__swiftPMEntryPoint() as CInt)
}
CFRunLoopRun()
