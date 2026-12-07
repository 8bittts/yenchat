// Every GhosttyResult goes through `vt(_:_:)` (conventions: Results).
// tests/217 scans this package and fails on a library call whose result is
// discarded or not passed through one of these functions.
import GhosttyVt

/// A failed library call, an off-executor call, or a host-side failure.
public enum VTError: Error, Equatable, CustomStringConvertible, Sendable {
    /// A library call returned a result other than the one the caller accepts.
    case result(call: String, code: Int32)
    /// A terminal handle was touched off its terminal queue.
    case offExecutor(call: String)
    /// A host-side step failed, such as the pty or a frame bitmap.
    case host(String)

    public var description: String {
        switch self {
        case let .result(call, code): return "\(call) returned \(code)"
        case let .offExecutor(call): return "\(call) ran off the terminal queue"
        case let .host(what): return what
        }
    }
}

/// Throw unless the call succeeded.
@inline(__always)
func vt(_ result: GhosttyResult, _ call: String) throws {
    if result != GHOSTTY_SUCCESS {
        throw VTError.result(call: call, code: result.rawValue)
    }
}

/// Success is true, GHOSTTY_NO_VALUE is false, and anything else throws.
@inline(__always)
func vtValue(_ result: GhosttyResult, _ call: String) throws -> Bool {
    if result == GHOSTTY_SUCCESS { return true }
    if result == GHOSTTY_NO_VALUE { return false }
    throw VTError.result(call: call, code: result.rawValue)
}

/// Copy a borrowed library string before the call that lent it returns
/// (conventions: Handles; guide-effects: copy what you want to keep).
func copyString(_ s: GhosttyString) -> String {
    guard let ptr = s.ptr, s.len > 0 else { return "" }
    return String(decoding: UnsafeBufferPointer(start: ptr, count: s.len), as: UTF8.self)
}

func copyBytes(_ s: GhosttyString) -> [UInt8] {
    guard let ptr = s.ptr, s.len > 0 else { return [] }
    return Array(UnsafeBufferPointer(start: ptr, count: s.len))
}
