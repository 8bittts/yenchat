import Darwin
import Foundation
import GhosttyVt
import Testing
@testable import YenVT

struct PageAllocatorTests {
    /// Other tests change the memory of a shared process.
    @Test func deletedPicturesLeaveTheProcess() throws {
        let marker = "YEN_VT_PICTURE_CHILD"
        let receipt = "Verified picture memory"
        if ProcessInfo.processInfo.environment[marker] == "1" {
            try Self.checkPictures()
            return print(receipt)
        }
        let child = try TestChild.process("PageAllocatorTests/deletedPictures", [marker: "1"])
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
