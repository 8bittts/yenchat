import Testing
@testable import YenVT

@MainActor @Suite(.serialized) struct WindowBlurTests {
    private static var calls: [[Int]] = []
    private static let setRadius: WindowBlur.SetRadius = { connection, window, radius in
        MainActor.assumeIsolated { calls.append([Int(connection), Int(window), Int(radius)]) }
        return 0
    }
    private static let connection: WindowBlur.Connection = { 0x77 }

    private static func symbol(_ name: String) -> UnsafeMutableRawPointer? {
        switch name {
        case "CGSSetWindowBackgroundBlurRadius": unsafeBitCast(setRadius, to: UnsafeMutableRawPointer.self)
        case "CGSDefaultConnectionForThread": unsafeBitCast(connection, to: UnsafeMutableRawPointer.self)
        default: nil
        }
    }

    private static func values(_ text: String) -> ConfigurationValues {
        ConfigurationValues.resolve(
            ConfigurationFile(text, source: "test"), themesDiffer: false, host: ConfigurationValuesTests.host
        ).values
    }

    /// src/apprt/embedded.zig yen_set_window_background_blur and the radius of src/config/Config.zig BackgroundBlur.cval.
    @Test(arguments: [
        ("background-opacity = 0.9\nbackground-blur = true", 20), ("background-opacity = 0.9\nbackground-blur = 7", 7),
        ("background-opacity = 0\nbackground-blur = false", 0), ("background-opacity = 0.5", 0),
        ("background-opacity = 0.9\nbackground-blur = macos-glass-regular", -1),
        ("background-opacity = 0.9\nbackground-blur = macos-glass-clear", -2),
        ("background-opacity = 1\nbackground-blur = true", nil), ("background-blur = 7", nil)
    ]) func windowBlurCallsTheWindowServerAsTheEngine(_ text: String, _ radius: Int?) {
        Self.calls = []
        WindowBlur.set(Self.values(text), window: 41, symbol: Self.symbol)
        #expect(Self.calls == (radius.map { [[0x77, 41, $0]] } ?? []))
    }

    /// The functions are private, so a macOS without one of them must cost the blur and not the app.
    @Test(arguments: ["CGSSetWindowBackgroundBlurRadius", "CGSDefaultConnectionForThread"])
    func windowBlurWithoutASymbolDoesNothing(_ missing: String) {
        Self.calls = []
        let values = Self.values("background-opacity = 0.9\nbackground-blur = true")
        WindowBlur.set(values, window: 41) { $0 == missing ? nil : Self.symbol($0) }
        #expect(Self.calls.isEmpty)
    }

    @Test func windowBlurFindsBothFunctionsInThisSystem() {
        #expect(WindowBlur.symbol("CGSSetWindowBackgroundBlurRadius") != nil)
        #expect(WindowBlur.symbol("CGSDefaultConnectionForThread") != nil)
        #expect(WindowBlur.symbol("CGSNoSuchFunction") == nil)
    }
}
