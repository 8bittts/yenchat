import Darwin

/// The blur of what is behind a window.
public enum WindowBlur {
    typealias SetRadius = @convention(c) (_ connection: UInt, _ window: UInt, _ radius: Int32) -> Int32
    typealias Connection = @convention(c) () -> UInt

    static func set(_ values: ConfigurationValues, window: UInt, symbol: (String) -> UnsafeMutableRawPointer?) {}

    static func symbol(_ name: String) -> UnsafeMutableRawPointer? { nil }
}
