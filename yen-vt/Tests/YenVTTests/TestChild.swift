import Darwin
import Foundation
import Testing

/// One test of this bundle in a process of its own.
/// Swift Testing's exit helper loses the sanitizer preload before the test bundle loads.
enum TestChild {
    static let sanitizer = (0..<_dyld_image_count()).compactMap { _dyld_get_image_name($0) }
        .map { String(cString: $0) }.first { $0.hasSuffix("/libclang_rt.tsan_osx_dynamic.dylib") }

    static func process(_ filter: String, _ environment: [String: String]) throws -> Process {
        let args = CommandLine.arguments
        let index = try #require(args.firstIndex(of: "--test-bundle-path"))
        let bundle = try #require(args.dropFirst(index + 1).first)
        let child = Process()
        child.executableURL = URL(fileURLWithPath: args[0])
        child.arguments = ["--test-bundle-path", bundle, "--no-parallel", "--filter", filter,
                           bundle, "--testing-library", "swift-testing"]
        var env = ProcessInfo.processInfo.environment.merging(environment) { $1 }
        env["DYLD_INSERT_LIBRARIES"] = sanitizer
        child.environment = env
        return child
    }

    /// Run the check of one test in a process of its own, because other tests change the memory of a shared one.
    static func alone(_ test: String, _ check: () async throws -> Void) async throws {
        let marker = "YEN_VT_ALONE", receipt = "Verified \(test)"
        if ProcessInfo.processInfo.environment[marker] == test {
            try await check()
            return print(receipt)
        }
        let child = try process(test, [marker: test]), output = Pipe()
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

    static func footprint() -> UInt64 {
        var usage = rusage_info_current()
        let status = withUnsafeMutablePointer(to: &usage) {
            $0.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) { proc_pid_rusage(getpid(), RUSAGE_INFO_CURRENT, $0) }
        }
        precondition(status == 0)
        return usage.ri_phys_footprint
    }
}
