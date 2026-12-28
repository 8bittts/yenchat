import AppKit
import Testing
@testable import YEN
import YENKit

/// Keeps the person's screen and clipboard as they are while the app's own windows run: each window
/// stays fully transparent, no call can activate the app, change its Dock icon or start full screen,
/// and the general clipboard is one of the tool's own.
@MainActor
private func keepOffTheScreen() {
    func replace(_ type: AnyClass, _ name: String, _ body: (IMP) -> Any) {
        guard let method = class_getInstanceMethod(type, Selector(name)) else { preconditionFailure("No \(name)") }
        method_setImplementation(method, imp_implementationWithBlock(body(method_getImplementation(method))))
    }
    typealias Create = @convention(c) (Unmanaged<NSWindow>, Selector, NSRect, UInt, UInt, Bool) -> Unmanaged<NSWindow>?
    typealias SetAlpha = @convention(c) (NSWindow, Selector, CGFloat) -> Void
    let create = "initWithContentRect:styleMask:backing:defer:", setAlpha = "setAlphaValue:"
    replace(NSWindow.self, setAlpha) { original in
        let call = unsafeBitCast(original, to: SetAlpha.self)
        let block: @convention(block) (NSWindow, CGFloat) -> Void = { window, _ in call(window, Selector(setAlpha), 0) }
        return block
    }
    replace(NSWindow.self, create) { original in
        let call = unsafeBitCast(original, to: Create.self)
        let block: @convention(block) (Unmanaged<NSWindow>, NSRect, UInt, UInt, Bool) -> Unmanaged<NSWindow>? = {
            let window = call($0, Selector(create), $1, $2, $3, $4)
            window?.takeUnretainedValue().alphaValue = 0
            return window
        }
        return block
    }
    let clipboard = NSPasteboard.withUniqueName()
    let general: @convention(block) (AnyObject) -> NSPasteboard = { _ in clipboard }
    guard let method = class_getClassMethod(NSPasteboard.self, Selector("generalPasteboard")) else {
        preconditionFailure("No generalPasteboard")
    }
    method_setImplementation(method, imp_implementationWithBlock(general))
    let ignore: @convention(block) (NSObject) -> Void = { _ in }
    let refuse: @convention(block) (NSObject) -> Bool = { _ in false }
    for name in ["activate", "activateIgnoringOtherApps:", "setPresentationOptions:"] {
        replace(NSApplication.self, name) { _ in ignore }
    }
    replace(NSApplication.self, "setActivationPolicy:") { _ in refuse }
    replace(NSRunningApplication.self, "activateWithOptions:") { _ in refuse }
    replace(NSWindow.self, "toggleFullScreen:") { _ in ignore }
}

// Runs the app's direct pane tests with the app's own delegate and without launching the app:
// no window can be seen and the process never activates.
setvbuf(stdout, nil, _IOLBF, 0)
precondition(yen_init(1, CommandLine.unsafeArgv) == 0, "yen_init failed")
NSApplication.shared.setActivationPolicy(.prohibited)
MainActor.assumeIsolated { keepOffTheScreen() }
let delegate = AppDelegate()
NSApp.delegate = delegate
Task { @MainActor in
    exit(await Testing.__swiftPMEntryPoint() as CInt)
}
CFRunLoopRun()
