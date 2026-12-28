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
}
