import AppKit
import Combine

/// Keep terminal view identity stable while disabling all frame observers when unused.
@MainActor
enum TerminalFrameEvents {
    static func publisher(enabled: Bool, surface: NSView?, window: NSWindow?,
                          center: NotificationCenter = .default) -> AnyPublisher<Void, Never> {
        guard enabled else { return Empty().eraseToAnyPublisher() }
        var sources: [AnyPublisher<Void, Never>] = []
        if let surface {
            sources.append(center.publisher(for: NSView.frameDidChangeNotification, object: surface)
                .map { _ in () }.eraseToAnyPublisher())
        }
        if let window {
            for name in [NSWindow.didResizeNotification, NSWindow.didMoveNotification] {
                sources.append(center.publisher(for: name, object: window)
                    .map { _ in () }.eraseToAnyPublisher())
            }
        }
        return Publishers.MergeMany(sources).eraseToAnyPublisher()
    }
}

/// Hands `.onReceive` the same publisher until its inputs change, so SwiftUI keeps one
/// subscription across body evaluations. The publisher holds its surface and window, so
/// their identifiers cannot be reused while it is kept.
@MainActor
final class TerminalFrameEventsSource {
    private struct Inputs: Equatable {
        let center: ObjectIdentifier
        let surface: ObjectIdentifier?
        let window: ObjectIdentifier?
    }

    private static let disabled = Empty<Void, Never>().eraseToAnyPublisher()
    private var inputs: Inputs?
    private var current = TerminalFrameEventsSource.disabled
    #if DEBUG
    private(set) var testingBuildCount = 0
    #endif

    func publisher(enabled: Bool, surface: NSView?, window: NSWindow?,
                   center: NotificationCenter = .default) -> AnyPublisher<Void, Never> {
        guard enabled else {
            inputs = nil
            current = Self.disabled
            return current
        }
        let inputs = Inputs(
            center: ObjectIdentifier(center),
            surface: surface.map { ObjectIdentifier($0) },
            window: window.map { ObjectIdentifier($0) }
        )
        guard inputs != self.inputs else { return current }
        let built = TerminalFrameEvents.publisher(enabled: true, surface: surface, window: window, center: center)
        #if DEBUG
        testingBuildCount += 1
        #endif
        self.inputs = inputs
        current = built
        return built
    }
}
