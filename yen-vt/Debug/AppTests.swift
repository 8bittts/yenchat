import AppKit
import Testing
@testable import YEN
import YENKit
import YenVT

/// Keeps the person's screen and clipboard as they are while the app's own windows run: each window
/// stays fully transparent, no call can activate the app, change its Dock icon or start full screen,
/// and each clipboard is one of the tool's own.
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
            window?.takeUnretainedValue().ignoresMouseEvents = true
            return window
        }
        return block
    }
    // Every app shares the general clipboard and the ones with a name, as Find does.
    typealias Named = @convention(c) (AnyObject, Selector, NSString) -> NSPasteboard
    guard let general = class_getClassMethod(NSPasteboard.self, Selector("generalPasteboard")),
          let named = class_getClassMethod(NSPasteboard.self, Selector("pasteboardWithName:")) else {
        preconditionFailure("No pasteboards")
    }
    let open = unsafeBitCast(method_getImplementation(named), to: Named.self)
    func own(_ name: String) -> NSPasteboard {
        open(NSPasteboard.self, Selector("pasteboardWithName:"), "vt-app-tests.\(getpid()).\(name)" as NSString)
    }
    let ownGeneral: @convention(block) (AnyObject) -> NSPasteboard = { _ in own("general") }
    let ownNamed: @convention(block) (AnyObject, NSString) -> NSPasteboard = { own($1 as String) }
    method_setImplementation(general, imp_implementationWithBlock(ownGeneral))
    method_setImplementation(named, imp_implementationWithBlock(ownNamed))
    let ignore: @convention(block) (NSObject) -> Void = { _ in }
    let refuse: @convention(block) (NSObject) -> Bool = { _ in false }
    for name in ["activate", "activateIgnoringOtherApps:"] { replace(NSApplication.self, name) { _ in ignore } }
    // Full screen of the app's own kind reads these back to place its window.
    nonisolated(unsafe) var options: UInt = 0
    let setOptions: @convention(block) (NSObject, UInt) -> Void = { options = $1 }
    let getOptions: @convention(block) (NSObject) -> UInt = { _ in options }
    replace(NSApplication.self, "setPresentationOptions:") { _ in setOptions }
    replace(NSApplication.self, "presentationOptions") { _ in getOptions }
    replace(NSApplication.self, "setActivationPolicy:") { _ in refuse }
    replace(NSRunningApplication.self, "activateWithOptions:") { _ in refuse }
    replace(NSWindow.self, "toggleFullScreen:") { _ in ignore }
}

// Secure input belongs to the whole session of the person, so these two stand in for Carbon's.
@_cdecl("EnableSecureEventInput") func enableSecureEventInput() -> Int32 { 0 }
@_cdecl("DisableSecureEventInput") func disableSecureEventInput() -> Int32 { 0 }

// Runs the app's direct pane tests with the app's own delegate and without launching the app:
// no window can be seen and the process never activates.
setvbuf(stdout, nil, _IOLBF, 0)
if CommandLine.arguments.dropFirst().first == "--read-config" {
    precondition(YEN.initialize(count: Int(CommandLine.argc) - 1, arguments: CommandLine.unsafeArgv + 1), "yen_init failed")
    let answers = try MainActor.assumeIsolated { try JSONEncoder().encode(TypedConfigTests.answers()) }
    print(String(decoding: answers, as: UTF8.self))
    exit(0)
}
if CommandLine.arguments.dropFirst().first == "--pane-choice" {
    print(MainActor.assumeIsolated { YEN.DirectSurface.isEnabled } ? "direct" : "engine")
    exit(0)
}
// The file limit of an app from the Finder; a shell can have the highest one already.
var limit = rlimit()
getrlimit(RLIMIT_NOFILE, &limit)
limit.rlim_cur = 256
setrlimit(RLIMIT_NOFILE, &limit)
if CommandLine.arguments.dropFirst().first == "--start-process" {
    if CommandLine.arguments[2] == "engine" {
        precondition(yen_init(1, CommandLine.unsafeArgv) == 0, "yen_init failed")
    } else {
        ProcessStart.run()
    }
    getrlimit(RLIMIT_NOFILE, &limit)
    // The system gives a process no more than this, whatever its own limit says.
    var most: Int32 = 0, size = MemoryLayout<Int32>.size
    sysctlbyname("kern.maxfilesperproc", &most, &size, nil, 0)
    let pipe = signal(SIGPIPE, SIG_DFL)
    let ignored = unsafeBitCast(pipe, to: Int.self) == unsafeBitCast(SIG_IGN, to: Int.self)
    print("LANG=\(getenv("LANG").map { String(cString: $0) } ?? "none") locale=\(String(cString: setlocale(LC_ALL, nil)))",
          "files=\(min(limit.rlim_cur, rlim_t(most))) SIGPIPE=\(ignored ? "ignored" : "default")")
    exit(0)
}
precondition(YEN.initialize(count: 1, arguments: CommandLine.unsafeArgv), "yen_init failed")
NSApplication.shared.setActivationPolicy(.prohibited)
MainActor.assumeIsolated { keepOffTheScreen() }
let delegate = AppDelegate()
NSApp.delegate = delegate
Task { @MainActor in
    let status = await Testing.__swiftPMEntryPoint() as CInt
    // Undo holds the panes that were closed last, and a terminal closes on its pane's own queue.
    delegate.undoManager.removeAllActions()
    KeptWindows.dropPanes()
    for _ in 0..<100 where openTerminals() > 0 { try? await Task.sleep(for: .milliseconds(100)) }
    // The tests' own report goes to the same stream.
    fputs("Open terminals: \(openTerminals())\n", stderr)
    exit(status)
}
CFRunLoopRun()
