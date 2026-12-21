#if os(macOS)
import AppKit

extension NSApplication {
    func yenActivateCompat() {
        activate()
    }
}
#endif // os(macOS)
