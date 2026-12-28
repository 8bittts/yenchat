import Darwin
import Dispatch
import GhosttyVt
import Synchronization

/// The terminal's memory. malloc keeps the pages of a freed picture in the process, so large blocks are mappings.
enum PageAllocator {
    static let threshold = 64 << 10
    /// More than the address space of a process, and small enough to round up.
    private static let most = 1 << 47
    private static let page = Int(getpagesize())

    /// Freed pages wait a moment for the next picture, because each new page costs a fault and a clear.
    private struct Spare {
        static let limit = 64 << 20
        var ranges: [Range<Int>] = []
        var changes = 0
        var expires = false

        mutating func take(_ count: Int, from index: Int?) -> Int? {
            guard let index, ranges[index].count >= count else { return nil }
            let start = ranges[index].lowerBound
            ranges[index] = start + count..<ranges[index].upperBound
            if ranges[index].isEmpty { ranges.remove(at: index) }
            changes += 1
            return start
        }

        /// Returns what does not fit.
        mutating func add(_ range: Range<Int>) -> [Range<Int>] {
            var range = range
            ranges.removeAll { other in
                guard other.upperBound == range.lowerBound || other.lowerBound == range.upperBound else { return false }
                range = min(other.lowerBound, range.lowerBound)..<max(other.upperBound, range.upperBound)
                return true
            }
            let end = min(range.upperBound, range.lowerBound + Self.limit)
            ranges.append(range.lowerBound..<end)
            changes += 1
            var dropped = end < range.upperBound ? [end..<range.upperBound] : []
            while ranges.count > 4 || ranges.reduce(0, { $0 + $1.count }) > Self.limit {
                dropped.append(ranges.removeFirst())
            }
            return dropped
        }
    }
    private static let spare = Mutex(Spare())

    /// The library repeats the size and alignment of a block, so each call chooses the same way.
    private static func isMapped(_ size: Int, _ alignment: UInt8) -> Bool {
        size >= threshold && 1 << Int(alignment) <= page
    }

    private static func pages(_ size: Int) -> Int { (size + page - 1) & ~(page - 1) }

    private static func map(_ count: Int) -> UnsafeMutableRawPointer? {
        let start = spare.withLock { spare in
            spare.take(count, from: spare.ranges.indices.max { spare.ranges[$0].count < spare.ranges[$1].count })
        }
        if let start { return UnsafeMutableRawPointer(bitPattern: start) }
        let block = mmap(nil, count, PROT_READ | PROT_WRITE, MAP_ANON | MAP_PRIVATE, -1, 0)
        return block == MAP_FAILED ? nil : block
    }

    /// Take the pages behind a block. Darwin refuses a fixed address that is in use.
    private static func extend(_ end: Int, by count: Int) -> Bool {
        let taken = spare.withLock { spare in spare.take(count, from: spare.ranges.firstIndex { $0.lowerBound == end }) }
        if taken != nil { return true }
        var address = mach_vm_address_t(end)
        return mach_vm_allocate(mach_task_self_, &address, mach_vm_size_t(count), VM_FLAGS_FIXED) == KERN_SUCCESS
    }

    private static func release(_ range: Range<Int>) {
        let (dropped, starts, changes) = spare.withLock { spare in
            let dropped = spare.add(range), starts = !spare.expires
            spare.expires = true
            return (dropped, starts, spare.changes)
        }
        dropped.forEach(unmap)
        if starts { expire(changes) }
    }

    /// Give the spare pages back after half a second without a change.
    private static func expire(_ changes: Int) {
        DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + .milliseconds(500)) {
            let (old, now) = spare.withLock { spare -> ([Range<Int>], Int) in
                guard spare.changes == changes else { return ([], spare.changes) }
                defer { spare.ranges = []; spare.expires = false }
                return (spare.ranges, changes)
            }
            old.forEach(unmap)
            if now != changes { expire(now) }
        }
    }

    private static func unmap(_ range: Range<Int>) {
        precondition(munmap(UnsafeMutableRawPointer(bitPattern: range.lowerBound), range.count) == 0)
    }

    /// The library keeps this address for as long as a terminal lives.
    nonisolated(unsafe) static let shared: UnsafePointer<GhosttyAllocator> = {
        var functions = GhosttyAllocatorVtable()
        functions.alloc = { _, size, alignment, _ in
            guard size < most else { return nil }
            guard isMapped(size, alignment) else {
                var block: UnsafeMutableRawPointer?
                return posix_memalign(&block, max(16, 1 << Int(alignment)), size) == 0 ? block : nil
            }
            return map(pages(size))
        }
        // After nil the library copies the block itself.
        functions.remap = { _, block, size, alignment, new, _ in
            guard let block, isMapped(size, alignment), isMapped(new, alignment), new < most else { return nil }
            let start = Int(bitPattern: block), old = pages(size), wanted = pages(new)
            if wanted < old { release(start + wanted..<start + old) }
            if wanted > old, !extend(start + old, by: wanted - old) { return nil }
            return block
        }
        functions.free = { _, block, size, alignment, _ in
            guard let block, isMapped(size, alignment) else { return Darwin.free(block) }
            let start = Int(bitPattern: block)
            release(start..<start + pages(size))
        }
        let table = UnsafeMutablePointer<GhosttyAllocatorVtable>.allocate(capacity: 1)
        table.initialize(to: functions)
        let allocator = UnsafeMutablePointer<GhosttyAllocator>.allocate(capacity: 1)
        allocator.initialize(to: GhosttyAllocator(ctx: nil, vtable: UnsafePointer(table)))
        return UnsafePointer(allocator)
    }()
}
