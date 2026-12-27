import Foundation

final class ExecutorProbe: @unchecked Sendable {
    struct Record: Sendable, Equatable {
        let call: String
        let onTerminalQueue: Bool
    }

    private let lock = NSLock()
    private var records: [Record] = []

    private let observe: (@Sendable (Record) -> Void)?

    init(observe: (@Sendable (Record) -> Void)? = nil) {
        self.observe = observe
    }

    func note(_ call: String, onTerminalQueue: Bool) {
        let record = Record(call: call, onTerminalQueue: onTerminalQueue)
        lock.withLock { records.append(record) }
        observe?(record)
    }

    var all: [Record] {
        lock.lock()
        defer { lock.unlock() }
        return records
    }
}
