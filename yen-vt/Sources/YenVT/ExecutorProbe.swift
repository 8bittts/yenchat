// Where the calls that a guide rule places on or off the terminal queue
// actually ran. The render pipeline and the search note each such call right
// before they make it, so moving the call moves the note with it. Only the
// package's tests install a probe; a pane without one notes nothing.
import Foundation

final class ExecutorProbe: @unchecked Sendable {
    struct Record: Sendable, Equatable {
        let call: String
        let onTerminalQueue: Bool
    }

    private let lock = NSLock()
    private var records: [Record] = []

    func note(_ call: String, onTerminalQueue: Bool) {
        lock.lock()
        records.append(Record(call: call, onTerminalQueue: onTerminalQueue))
        lock.unlock()
    }

    var all: [Record] {
        lock.lock()
        defer { lock.unlock() }
        return records
    }
}
