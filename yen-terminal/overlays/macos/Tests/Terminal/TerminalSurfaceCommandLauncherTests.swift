import AppKit
import Testing
@testable import YEN

@MainActor
struct TerminalSurfaceCommandLauncherTests {
    @Test func theFileBrowserStartsOnAnEmptyPrompt() {
        let events = TerminalSurfaceCommandLauncher.launchEvents(for: TerminalSurfaceCommandLauncher.fileBrowserCommand)

        // Control+C drops what is typed there.
        #expect(events.map(\.key) == [.c, .y, .enter])
        #expect(events.first?.mods == .ctrl)
        #expect(events.map(\.text) == [nil, "y", "\r"])
    }

    /// A character without a key is left out without an error.
    @Test func everyPaletteCommandIsTypedInFull() {
        let commands = TerminalCommandPaletteView.shellCommandBlueprints.map(\.command)
        #expect(!commands.isEmpty)
        for command in commands {
            let steps = TerminalSurfaceCommandLauncher.commandInputSteps(for: command)
            #expect(steps.map(\.text).joined() == command)
        }
    }

    @Test func aCommandGoesToThePaneThatHasTheKeyboardThenToTheFallback() {
        func target(_ first: NSResponder, fallback: NSTextField?) -> NSTextField? {
            TerminalSurfaceCommandLauncher.resolvedTarget(firstResponder: first, fallback: fallback)
        }
        let fallback = NSTextField()
        let focused = NSTextField()
        let between = NSView()
        let inside = NSView()
        focused.addSubview(between)
        between.addSubview(inside)

        #expect(target(inside, fallback: fallback) === focused)
        #expect(target(NSView(), fallback: fallback) === fallback)
        #expect(target(NSView(), fallback: nil) == nil)
    }
}
