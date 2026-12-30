import Foundation

/// What a pane starts, with the text that its program reads first.
struct PaneStart: Sendable {
    var launch: LaunchSpec
    var input: [UInt8] = []

    /// Runs on the pane's start queue. It can read files, and it asks whether the pane is gone while it does.
    typealias Prepare = @Sendable (_ isCancelled: () -> Bool) throws -> PaneStart
}

/// The child of a pane. It can arrive after the pane's first input, because its start can take long.
final class PaneChild: @unchecked Sendable {
    private enum Stage { case preparing, spawning, launched, over }

    private let changed = NSCondition()
    private var stage = Stage.preparing
    private var cancelled = false
    private var running: PTYProcess?
    private var early: [UInt8] = []

    /// Nil before the start ends and after a start that failed.
    var process: PTYProcess? { changed.withLock { running } }

    var isCancelled: Bool { changed.withLock { cancelled } }

    /// Whether the program runs or ran. Until then a close cancels it.
    var hasLaunched: Bool { changed.withLock { stage == .launched } }

    /// No child came and none will come.
    var isOver: Bool { changed.withLock { stage == .over } }

    func write(_ bytes: [UInt8]) {
        changed.withLock {
            if let running { running.write(bytes) } else if stage != .over { early += bytes }
        }
    }

    // MARK: Start queue

    /// After this a close waits for the child, because the kernel can already have made it.
    func beginSpawn() throws {
        try changed.withLock {
            guard !cancelled else { throw CancellationError() }
            stage = .spawning
        }
    }

    /// The forked child asks this once before it becomes the program.
    func mayLaunch() -> Bool {
        changed.withLock {
            if !cancelled { stage = .launched }
            return !cancelled
        }
    }

    func arrive(_ process: PTYProcess, input: [UInt8]) {
        changed.withLock {
            running = process
            process.write(input + early)
            early = []
            changed.broadcast()
        }
    }

    /// The start ended without a child.
    func fail() {
        changed.withLock {
            stage = .over
            early = []
            changed.broadcast()
        }
    }

    // MARK: End

    /// A child that is still on its way ends when it arrives.
    func cancel() {
        changed.withLock {
            cancelled = true
            if stage == .preparing { stage = .over }
        }
    }

    /// The child, once a start that may already have one ends. Nil also when that takes longer than `limit`.
    func settled(within limit: TimeInterval? = nil) -> PTYProcess? {
        let end = limit.map(Date.init(timeIntervalSinceNow:)) ?? .distantFuture
        return changed.withLock {
            while running == nil, stage != .over, changed.wait(until: end) {}
            return running
        }
    }
}
