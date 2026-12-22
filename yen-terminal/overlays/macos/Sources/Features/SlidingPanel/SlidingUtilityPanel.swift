import Cocoa
import QuartzCore

/// Native Quick Terminal motion contract for every YEN sliding surface:
/// fixed geometry, rigid translation, alpha fade, 0.2 seconds, and ease-in in
/// both directions. Quick Terminal moves its window past the screen edge; the
/// transient Tab Sidebar reveals from behind a terminal window edge through
/// `EdgeRevealView`.
@MainActor
enum SlidingUtilityPanel {
    nonisolated static let defaultAnimationDuration: TimeInterval = 0.2

    nonisolated static func animationDuration(
        configuredDuration: TimeInterval = defaultAnimationDuration,
        reduceMotion: Bool = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
    ) -> TimeInterval {
        reduceMotion ? 0 : max(0, configuredDuration)
    }

    static func currentAnimationDuration(
        reduceMotion: Bool = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
    ) -> TimeInterval {
        let configuredDuration = AppDelegate.shared?
            .yen.config.quickTerminalAnimationDuration ?? defaultAnimationDuration
        return animationDuration(
            configuredDuration: configuredDuration,
            reduceMotion: reduceMotion
        )
    }

    /// The only animation envelope used by Quick Terminal and the transient
    /// Tab Sidebar. Ghostty's Quick Terminal is the reference: both directions
    /// use one fixed geometry transition, alpha, and an ease-in curve.
    /// A zero-duration animation context preserves this
    /// exact sequence for Reduce Motion without invoking an animator proxy
    /// outside a context (which could pick up AppKit's default duration).
    static func transition(
        duration: TimeInterval,
        changes: () -> Void,
        completion: (@MainActor @Sendable () -> Void)? = nil
    ) {
        // AppKit calls the completion on the main thread. Assert that
        // synchronously instead of hopping through a Task, so exit teardown
        // stays synchronous with the end of the animation.
        let completionHandler: (@Sendable () -> Void)? = completion.map { handler in
            { @Sendable in MainActor.assumeIsolated { handler() } }
        }
        NSAnimationContext.runAnimationGroup({ context in
            context.duration = duration
            context.timingFunction = CAMediaTimingFunction(name: .easeIn)
            changes()
        }, completionHandler: completionHandler)
    }
}
