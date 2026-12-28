import Darwin
import GhosttyVt

/// The terminal's memory. malloc keeps the pages of a freed picture in the process, so large blocks come from the kernel.
enum PageAllocator {
    static let threshold = 64 << 10

    /// `free` gets the size and alignment that `alloc` got, so both choose the same way.
    private static func isMapped(_ size: Int, _ alignment: UInt8) -> Bool {
        size >= threshold && 1 << Int(alignment) <= Int(getpagesize())
    }

    /// The library keeps this address for as long as a terminal lives.
    nonisolated(unsafe) static let shared: UnsafePointer<GhosttyAllocator> = {
        var functions = GhosttyAllocatorVtable()
        functions.alloc = { _, size, alignment, _ in
            guard isMapped(size, alignment) else {
                var block: UnsafeMutableRawPointer?
                return posix_memalign(&block, max(16, 1 << Int(alignment)), size) == 0 ? block : nil
            }
            let block = mmap(nil, size, PROT_READ | PROT_WRITE, MAP_ANON | MAP_PRIVATE, -1, 0)
            return block == MAP_FAILED ? nil : block
        }
        functions.free = { _, block, size, alignment, _ in
            guard isMapped(size, alignment) else { return Darwin.free(block) }
            precondition(munmap(block, size) == 0)
        }
        let table = UnsafeMutablePointer<GhosttyAllocatorVtable>.allocate(capacity: 1)
        table.initialize(to: functions)
        let allocator = UnsafeMutablePointer<GhosttyAllocator>.allocate(capacity: 1)
        allocator.initialize(to: GhosttyAllocator(ctx: nil, vtable: UnsafePointer(table)))
        return UnsafePointer(allocator)
    }()
}
