import Darwin
import Foundation
import GhosttyVt
import Synchronization
import Testing
@testable import YenVT

struct PageAllocatorTests {
    /// Other tests change the memory of a shared process.
    @Test func deletedPicturesLeaveTheProcess() throws {
        try Self.alone("deletedPictures", Self.checkPictures)
    }

    @Test func freedPagesServeTheNextPictureAndThenLeave() throws {
        try Self.alone("freedPages", Self.checkSparePages)
    }

    private static func alone(_ test: String, _ check: () throws -> Void) throws {
        let marker = "YEN_VT_PICTURE_CHILD"
        let receipt = "Verified picture memory"
        if ProcessInfo.processInfo.environment[marker] == "1" {
            try check()
            return print(receipt)
        }
        let child = try TestChild.process("PageAllocatorTests/\(test)", [marker: "1"])
        let output = Pipe()
        child.standardOutput = output
        child.standardError = output
        try child.run()
        let log = String(decoding: output.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
        child.waitUntilExit()
        try #require(child.terminationReason == .exit && child.terminationStatus == 0, "\(log)")
        try #require(!log.contains("WARNING: ThreadSanitizer"), "\(log)")
        try #require(log.split(separator: "\n").contains(Substring(receipt)), "\(log)")
        print(log.split(separator: "\n").filter { $0.hasPrefix("Pictures:") }.joined(separator: "\n"))
    }

    @Test func blocksKeepTheirBytesOnEveryThread() throws {
        let table = PageAllocator.shared.pointee.vtable.pointee
        let sizes = [1, 24, 4_096, PageAllocator.threshold - 1, PageAllocator.threshold, PageAllocator.threshold + 1, 300_001]
        let wrong = Mutex(0)
        DispatchQueue.concurrentPerform(iterations: 64) { turn in
            var blocks: [(UnsafeMutableRawPointer, Int, UInt8)] = []
            for size in sizes {
                for alignment in UInt8(0)...16 {
                    guard let block = table.alloc(nil, size, alignment, 0), Int(bitPattern: block) % (1 << Int(alignment)) == 0 else {
                        return wrong.withLock { $0 += 1 }
                    }
                    memset(block, Int32(turn), size)
                    blocks.append((block, size, alignment))
                }
            }
            for (block, size, alignment) in blocks {
                let bytes = UnsafeRawBufferPointer(start: block, count: size)
                if bytes.first != UInt8(turn) || bytes.last != UInt8(turn) { wrong.withLock { $0 += 1 } }
                table.free(nil, block, size, alignment, 0)
            }
        }
        #expect(wrong.withLock { $0 } == 0)
        #expect(table.alloc(nil, 1 << 50, 0, 0) == nil)
        #expect(table.alloc(nil, .max, 0, 0) == nil)
    }

    /// free chooses by the size it gets, so a block that crosses the threshold must move.
    @Test func aBlockThatCrossesTheThresholdMoves() throws {
        let table = PageAllocator.shared.pointee.vtable.pointee
        let remap = try #require(table.remap)
        let limit = PageAllocator.threshold
        for (old, new) in [(limit - 1, limit), (limit, limit - 1), (limit, 1), (100, 200), (limit, 1 << 50), (limit, .max)] {
            let block = try #require(table.alloc(nil, old, 0, 0))
            #expect(remap(nil, block, old, 0, new, 0) == nil, "\(old) to \(new)")
            table.free(nil, block, old, 0, 0)
        }
    }

    @Test func growingBlocksKeepTheirBytesOnEveryThread() throws {
        let table = PageAllocator.shared.pointee.vtable.pointee
        let remap = try #require(table.remap)
        let page = Int(getpagesize())
        let sizes = [5, 6, 7, 40, 9, 5, 300, 64].flatMap { [$0 * page - 1, $0 * page, $0 * page + 1] }
        let wrong = Mutex(0), kept = Mutex(0)
        DispatchQueue.concurrentPerform(iterations: 4) { pane in
            for turn in 0..<200 {
                let mark = UInt8(pane * 50 + turn % 50)
                var size = sizes[turn % sizes.count]
                guard var block = table.alloc(nil, size, 0, 0) else { return wrong.withLock { $0 += 1 } }
                memset(block, Int32(mark), size)
                for new in sizes {
                    if let same = remap(nil, block, size, 0, new, 0) {
                        if same != block { wrong.withLock { $0 += 1 } }
                        kept.withLock { $0 += 1 }
                    } else {
                        guard let copy = table.alloc(nil, new, 0, 0) else { return wrong.withLock { $0 += 1 } }
                        memcpy(copy, block, min(size, new))
                        table.free(nil, block, size, 0, 0)
                        block = copy
                    }
                    // Every byte equals the one before it and the first one is the mark.
                    let count = min(size, new)
                    if block.load(as: UInt8.self) != mark || memcmp(block, block + 1, count - 1) != 0 { wrong.withLock { $0 += 1 } }
                    memset(block, Int32(mark), new)
                    size = new
                }
                table.free(nil, block, size, 0, 0)
            }
        }
        #expect(wrong.withLock { $0 } == 0)
        #expect(kept.withLock { $0 } > 0)
    }

    @Test func plainOutputMapsNoPages() throws {
        try Ledger.withTerminal { terminal, ledger in
            for line in 1...50_000 { Self.write("line \(line) \u{1b}[31mred\u{1b}[0m e\u{301} \u{1F468}\u{200D}\u{1F469}\r\n", to: terminal) }
            #expect(ledger.large == 0)
            #expect(ledger.blocks.count > 0)
        }
    }

    @Test func everyBlockReturnsWithItsSize() throws {
        let ledger = try Ledger.withTerminal { terminal, ledger in
            let data = Data(repeating: 77, count: 512 * 512 * 4).base64EncodedString()
            for id in 1...4 { Self.write("\u{1b}_Ga=T,q=2,f=32,i=\(id),s=512,v=512;\(data)\u{1b}\\", to: terminal) }
            #expect(ledger.large >= 4)
            #expect(ledger.grown > 0)
            try vt(ghostty_terminal_resize(terminal, 200, 60, 10, 20), "resize")
            return ledger
        }
        #expect(ledger.blocks.isEmpty)
        #expect(ledger.mismatches == 0)
    }

    @Test func aRefusedBlockLosesOnlyThePicture() throws {
        try Ledger.withTerminal { terminal, ledger in
            ledger.refusing = true
            let data = Data(repeating: 77, count: 512 * 512 * 4).base64EncodedString()
            Self.write("\u{1b}_Ga=T,q=2,f=32,i=1,s=512,v=512;\(data)\u{1b}\\", to: terminal)
            #expect(ledger.refusals > 0)
            Self.write("\u{1b}[2J\u{1b}[Hstill here", to: terminal)
            var column: UInt16 = 0
            try vt(ghostty_terminal_get(terminal, GHOSTTY_TERMINAL_DATA_CURSOR_X, &column), "cursor")
            #expect(column == 10)
        }
    }

    private static func write(_ text: String, to terminal: GhosttyTerminal) {
        Array(text.utf8).withUnsafeBufferPointer { ghostty_terminal_vt_write(terminal, $0.baseAddress, $0.count) }
    }

    private static func checkPictures() throws {
        let geometry = Geometry(cols: 80, rows: 24, cellWidth: 10, cellHeight: 20)
        var core: TerminalCore? = try TerminalCore(geometry: geometry, scrollback: .reference, label: "pictures")
        try core?.applyImageStorageLimit(320_000_000)
        try fill(core, pictures: 1)
        let start = footprint()
        for _ in 1...3 { try fill(core, pictures: 300) }
        let deleted = footprint()
        core = nil
        print("Pictures: \(start >> 20) MB, deleted \(deleted >> 20) MB, freed \(footprint() >> 20) MB")
        // The store held 300 MB.
        #expect(deleted < start + 100 << 20)
    }

    private static func checkSparePages() throws {
        let table = PageAllocator.shared.pointee.vtable.pointee
        let remap = try #require(table.remap)
        let size = 1 << 20
        let whole = try #require(table.alloc(nil, 4 * size, 0, 0))
        memset(whole, 1, 4 * size)
        table.free(nil, whole, 4 * size, 0, 0)
        #expect(isMapped(whole), "The next picture pays for new pages")

        let first = try #require(table.alloc(nil, size, 0, 0))
        let second = try #require(table.alloc(nil, size, 0, 0))
        try #require(first == whole && second == whole + size)
        memset(first, 2, size)
        memset(second, 3, size)
        #expect(remap(nil, first, size, 0, 2 * size, 0) == nil, "The next address is in use")
        table.free(nil, second, size, 0, 0)
        #expect(remap(nil, first, size, 0, 3 * size, 0) == first)
        #expect(remap(nil, first, 3 * size, 0, size, 0) == first)
        #expect(UnsafeRawBufferPointer(start: first, count: size).allSatisfy { $0 == 2 })

        #expect(waitUntil(2) { !isMapped(first + size) && !isMapped(first + 4 * size - 1) }, "Spare pages stay")
        #expect(isMapped(first))
        // No page waits now, so the kernel gives the pages behind the block.
        #expect(remap(nil, first, size, 0, 2 * size, 0) == first)
        memset(first, 4, 2 * size)
        table.free(nil, first, 2 * size, 0, 0)

        let large = try #require(table.alloc(nil, 200 * size, 0, 0))
        table.free(nil, large, 200 * size, 0, 0)
        #expect(!isMapped(large + 100 * size), "The spare pages have no limit")
        #expect(waitUntil(2) { !isMapped(large) && !isMapped(first) }, "Spare pages stay")
    }

    /// Darwin's mincore also succeeds for an address without a mapping.
    private static func isMapped(_ address: UnsafeMutableRawPointer) -> Bool {
        var start = mach_vm_address_t(UInt(bitPattern: address)), size: mach_vm_size_t = 0, object: mach_port_t = 0
        var info = vm_region_basic_info_data_64_t()
        var count = mach_msg_type_number_t(MemoryLayout<vm_region_basic_info_data_64_t>.size / MemoryLayout<integer_t>.size)
        let result = withUnsafeMutablePointer(to: &info) {
            $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
                mach_vm_region(mach_task_self_, &start, &size, VM_REGION_BASIC_INFO_64, $0, &count, &object)
            }
        }
        return result == KERN_SUCCESS && start <= UInt(bitPattern: address)
    }

    private static func fill(_ core: TerminalCore?, pictures: Int) throws {
        let core = try #require(core)
        let side = 512
        let data = Array(Data(repeating: 77, count: side * side * 4).base64EncodedString().utf8)
        for id in 1...pictures {
            core.write(Array("\u{1b}[H\u{1b}_Ga=T,q=2,C=1,f=32,i=\(id),s=\(side),v=\(side),c=4,r=2;".utf8) + data + [0x1B, 0x5C])
        }
        try #require(core.memory().imageBytes == UInt64(pictures * side * side * 4))
        core.write(Array("\u{1b}_Ga=d,d=A,q=2\u{1b}\\".utf8))
        try #require(core.memory().imageBytes == 0)
    }

    private static func footprint() -> UInt64 {
        var info = task_vm_info_data_t()
        var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<integer_t>.size)
        let result = withUnsafeMutablePointer(to: &info) {
            $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
                task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count)
            }
        }
        precondition(result == KERN_SUCCESS)
        return info.phys_footprint
    }
}

/// Passes each call to the allocator and compares each free with its alloc. Used on one thread.
private final class Ledger {
    var blocks: [UnsafeMutableRawPointer: (Int, UInt8)] = [:]
    var large = 0
    var grown = 0
    var mismatches = 0
    var refusing = false
    var refusals = 0

    static func withTerminal<T>(_ body: (GhosttyTerminal, Ledger) throws -> T) throws -> T {
        try VTLibrary.bootstrap()
        let ledger = Ledger()
        var table = GhosttyAllocatorVtable()
        table.alloc = { context, size, alignment, caller in
            let ledger = Ledger.from(context)
            if size >= PageAllocator.threshold {
                ledger.large += 1
                if ledger.refusing {
                    ledger.refusals += 1
                    return nil
                }
            }
            let block = PageAllocator.shared.pointee.vtable.pointee.alloc(nil, size, alignment, caller)
            if let block { ledger.blocks[block] = (size, alignment) }
            return block
        }
        table.free = { context, block, size, alignment, caller in
            let ledger = Ledger.from(context)
            if let block, ledger.blocks.removeValue(forKey: block).map({ $0 == (size, alignment) }) != true { ledger.mismatches += 1 }
            PageAllocator.shared.pointee.vtable.pointee.free(nil, block, size, alignment, caller)
        }
        table.remap = { context, block, size, alignment, new, caller in
            let ledger = Ledger.from(context)
            if let block, ledger.blocks[block].map({ $0 == (size, alignment) }) != true { ledger.mismatches += 1 }
            let moved = PageAllocator.shared.pointee.vtable.pointee.remap?(nil, block, size, alignment, new, caller)
            if let moved {
                ledger.blocks[moved] = (new, alignment)
                ledger.grown += 1
            }
            return moved
        }
        return try withUnsafePointer(to: table) { table in
            try withExtendedLifetime(ledger) {
                try withUnsafePointer(to: GhosttyAllocator(ctx: Unmanaged.passUnretained(ledger).toOpaque(), vtable: table)) { allocator in
                    var made: GhosttyTerminal?
                    try vt(ghostty_terminal_new(allocator, &made, 80, 24), "terminal_new")
                    let terminal = try #require(made)
                    defer { ghostty_terminal_free(terminal) }
                    try vt(ghostty_terminal_resize(terminal, 80, 24, 10, 20), "resize")
                    var limit: UInt64 = 320_000_000
                    try vt(ghostty_terminal_set(terminal, GHOSTTY_TERMINAL_OPT_KITTY_IMAGE_STORAGE_LIMIT, &limit), "limit")
                    return try body(terminal, ledger)
                }
            }
        }
    }

    private static func from(_ context: UnsafeMutableRawPointer?) -> Ledger {
        Unmanaged<Ledger>.fromOpaque(context!).takeUnretainedValue()
    }
}
