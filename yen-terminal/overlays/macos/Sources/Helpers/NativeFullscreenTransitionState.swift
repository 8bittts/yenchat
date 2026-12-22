import AppKit
import ObjectiveC.runtime

enum NativeFullscreenTransitionPhase: String {
    case none
    case entering
    case exiting

    var isTransitioning: Bool {
        self != .none
    }
}

private var yenNativeFullscreenTransitionPhaseKey: UInt8 = 0

extension NSWindow {
    var yenNativeFullscreenTransitionPhase: NativeFullscreenTransitionPhase {
        get {
            guard
                let rawValue = objc_getAssociatedObject(
                    self,
                    &yenNativeFullscreenTransitionPhaseKey
                ) as? NSString,
                let phase = NativeFullscreenTransitionPhase(rawValue: rawValue as String)
            else {
                return .none
            }

            return phase
        }
        set {
            let oldValue = yenNativeFullscreenTransitionPhase
            guard oldValue != newValue else { return }

            objc_setAssociatedObject(
                self,
                &yenNativeFullscreenTransitionPhaseKey,
                newValue.rawValue as NSString,
                .OBJC_ASSOCIATION_RETAIN_NONATOMIC
            )

            NotificationCenter.default.post(
                name: .yenNativeFullscreenTransitionDidChange,
                object: self
            )
        }
    }

    var yenIsNativeFullscreenTransitioning: Bool {
        yenNativeFullscreenTransitionPhase.isTransitioning
    }

    var yenIsEffectivelyFullscreen: Bool {
        styleMask.contains(.fullScreen) || yenIsNativeFullscreenTransitioning
    }
}

extension Notification.Name {
    static let yenNativeFullscreenTransitionDidChange = Notification.Name(
        "com.yenchat.yen.nativeFullscreenTransitionDidChange"
    )
}
