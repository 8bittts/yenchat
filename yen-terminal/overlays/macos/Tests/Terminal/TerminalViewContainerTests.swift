//
//  TerminalViewContainerTests.swift
//  YEN
//
//  Created by Lukas on 26.02.2026.
//

import Combine
import SwiftUI
import Testing
@testable import YEN

@MainActor
final class MockTerminalViewContainer: TerminalViewContainer {
    override var windowThemeFrameView: NSView? {
        NSView()
    }
}

final class MockConfig: YEN.Config {
    internal init(backgroundBlur: YEN.Config.BackgroundBlur, backgroundColor: Color, backgroundOpacity: Double) {
        self._backgroundBlur = backgroundBlur
        self._backgroundColor = backgroundColor
        self._backgroundOpacity = backgroundOpacity
        super.init(config: nil)
    }

    var _backgroundBlur: YEN.Config.BackgroundBlur
    var _backgroundColor: Color
    var _backgroundOpacity: Double

    override var backgroundBlur: YEN.Config.BackgroundBlur {
        _backgroundBlur
    }

    override var backgroundColor: Color {
        _backgroundColor
    }

    override var backgroundOpacity: Double {
        _backgroundOpacity
    }
}

@MainActor
struct TerminalViewContainerTests {
    @Test func windowEventsComeOnlyFromTheContainersWindow() {
        let container = TerminalViewContainer(terminalContentView: NSView(), dockedSidebarVisibility: { _ in false })
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 800, height: 600),
            styleMask: [.titled], backing: .buffered, defer: false)
        let otherWindow = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 800, height: 600),
            styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        otherWindow.isReleasedWhenClosed = false
        defer { window.contentView = nil; window.orderOut(nil); otherWindow.orderOut(nil) }

        var stateChanges: [NSWindow] = []
        var fullscreenTransitions: [NSWindow] = []
        let subscription = container.windowEvents.publisher.sink { event in
            switch event {
            case .stateChanged(let eventWindow): stateChanges.append(eventWindow)
            case .fullscreenTransition(let eventWindow): fullscreenTransitions.append(eventWindow)
            }
        }
        defer { subscription.cancel() }

        let names: [Notification.Name] = [
            NSWindow.didBecomeKeyNotification,
            NSWindow.didResignKeyNotification,
            NSWindow.didBecomeMainNotification,
            NSWindow.didResignMainNotification,
            NSWindow.didChangeOcclusionStateNotification,
        ]
        for name in names {
            NotificationCenter.default.post(name: name, object: window)
        }
        #expect(stateChanges.isEmpty)

        window.contentView = container
        for name in names {
            NotificationCenter.default.post(name: name, object: otherWindow)
        }
        NotificationCenter.default.post(name: .yenNativeFullscreenTransitionDidChange, object: otherWindow)
        #expect(stateChanges.isEmpty)
        #expect(fullscreenTransitions.isEmpty)

        for name in names {
            NotificationCenter.default.post(name: name, object: window)
        }
        NotificationCenter.default.post(name: .yenNativeFullscreenTransitionDidChange, object: window)
        #expect(stateChanges.count == names.count)
        #expect(stateChanges.allSatisfy { $0 === window })
        #expect(fullscreenTransitions.count == 1)
        #expect(fullscreenTransitions.first === window)

        window.contentView = nil
        for name in names {
            NotificationCenter.default.post(name: name, object: window)
        }
        #expect(stateChanges.count == names.count)
    }

    @Test(arguments: [
        (NSWindow.didBecomeKeyNotification, true),
        (NSWindow.didResignKeyNotification, true),
        (NSWindow.didEnterFullScreenNotification, true),
        (NSWindow.didExitFullScreenNotification, true),
        (NSWindow.didMiniaturizeNotification, false),
        (NSWindow.didDeminiaturizeNotification, false),
        (.yenNativeFullscreenTransitionDidChange, true),
        (NSWindow.didBecomeMainNotification, false),
        (NSWindow.didResignMainNotification, false),
        (NSWindow.didChangeOcclusionStateNotification, false),
    ]) func aWindowEventAsksOnceAboutTheSidebar(name: Notification.Name, asks: Bool) async {
        var asked = 0
        let container = TerminalViewContainer(terminalContentView: NSView(), dockedSidebarVisibility: { _ in
            asked += 1
            return false
        })
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 800, height: 600),
            styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        defer { window.contentView = nil; window.orderOut(nil) }
        window.contentView = container
        await mainQueueTurn()

        asked = 0
        NotificationCenter.default.post(name: name, object: window)
        await mainQueueTurn()
        #expect(asked == (asks ? 1 : 0))
    }

    private func mainQueueTurn() async {
        await withCheckedContinuation { continuation in DispatchQueue.main.async { continuation.resume() } }
    }

    /// A later attach shows as a flicker when a new tab opens.
    @Test func aGlassWindowHasItsGlassAtOnce() {
        let view = MockTerminalViewContainer {
            EmptyView()
        }

        let config = MockConfig(backgroundBlur: .macosGlassRegular, backgroundColor: .clear, backgroundOpacity: 1)
        view.yenConfigDidChange(config, preferredBackgroundColor: nil)

        #expect(view.glassEffectView != nil)
    }
}
