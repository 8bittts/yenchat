import AppKit

/// The blur of what is behind a window. macOS has no public function for a blur with a radius.
public enum WindowBlur {
    typealias SetRadius = @convention(c) (_ connection: UInt, _ window: UInt, _ radius: Int32) -> Int32
    typealias Connection = @convention(c) () -> UInt

    @MainActor public static func set(_ values: ConfigurationValues, on window: NSWindow) {
        set(values, window: UInt(bitPattern: window.windowNumber), symbol: symbol)
    }

    static func set(_ values: ConfigurationValues, window: UInt, symbol: (String) -> UnsafeMutableRawPointer?) {
        guard values.backgroundOpacity < 1,
              let setRadius = symbol("CGSSetWindowBackgroundBlurRadius"),
              let connection = symbol("CGSDefaultConnectionForThread") else { return }
        _ = unsafeBitCast(setRadius, to: SetRadius.self)(
            unsafeBitCast(connection, to: Connection.self)(), window, Int32(values.backgroundBlur.radius)
        )
    }

    /// A lookup at run time: with a direct link, a macOS without the function could not start the app.
    /// -2 is `RTLD_DEFAULT`, which Swift does not import.
    static func symbol(_ name: String) -> UnsafeMutableRawPointer? {
        dlsym(UnsafeMutableRawPointer(bitPattern: -2), name)
    }
}
