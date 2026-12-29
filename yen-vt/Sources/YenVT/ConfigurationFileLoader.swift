import Darwin
import Foundation

extension ConfigurationTraversal {
    static func load(rootBytes: [UInt8], homeBytes: [UInt8]? = nil) -> Self {
        Self(rootBytes: rootBytes, homeBytes: homeBytes,
             resolveRelative: ConfigurationInput.resolve, open: ConfigurationInput.open)
    }
}

final class ConfigurationInput {
    typealias Failure = ConfigurationTraversal.Failure

    private let descriptor: Int32

    private init(_ descriptor: Int32) {
        self.descriptor = descriptor
    }

    // The scanner can stop on a long line without asking the reader for EOF.
    deinit { _ = Darwin.close(descriptor) }

    static func open(_ path: [UInt8]) -> Result<ConfigurationTraversal.Reader, Failure> {
        regularFile(path).map { $0.input.read }
    }

    static func contents(_ path: [UInt8], limit: Int, isCancelled: () -> Bool = { false }) throws -> [UInt8]? {
        guard !path.isEmpty, !isCancelled() else { return nil }
        let slash = UInt8(ascii: "/")
        let absolute = path.first == slash ? path : Array(FileManager.default.currentDirectoryPath.utf8) + [slash] + path
        guard case .success(let file) = regularFile(absolute), file.size <= limit else { return nil }
        var bytes = [UInt8]()
        while let chunk = try file.input.read() {
            guard chunk.count <= limit - bytes.count, !isCancelled() else { return nil }
            bytes += chunk
        }
        return bytes
    }

    static func isMissing(_ path: [UInt8]) -> Bool {
        if case .failure(.missing) = open(path) { true } else { false }
    }

    static func isNonemptyRegularFile(_ path: [UInt8]) -> Bool {
        guard case .success(let file) = regularFile(path) else { return false }
        return file.size > 0
    }

    /// The size of a file or a folder that the user can read.
    static func size(_ path: [UInt8]) -> Result<off_t, Failure> {
        acquire(path).flatMap { $0.information() }.map(\.st_size)
    }

    private static func regularFile(_ path: [UInt8]) -> Result<(input: ConfigurationInput, size: off_t), Failure> {
        acquire(path).flatMap { input in
            input.information().flatMap { info in
                info.st_mode & mode_t(S_IFMT) == mode_t(S_IFREG) ? .success((input, info.st_size)) : .failure(.notFile)
            }
        }
    }

    private func information() -> Result<stat, Failure> {
        var info = stat()
        while Darwin.fstat(descriptor, &info) != 0 {
            let code = errno
            if code != EINTR { return .failure(Self.failure(code)) }
        }
        return .success(info)
    }

    private func read() throws -> [UInt8]? {
        var chunk = [UInt8](repeating: 0, count: 2048)
        while true {
            let count = chunk.withUnsafeMutableBytes { Darwin.read(descriptor, $0.baseAddress!, $0.count) }
            if count > 0 {
                chunk.removeLast(chunk.count - count)
                return chunk
            }
            if count == 0 { return nil }
            let code = errno
            if code != EINTR { throw Self.failure(code) }
        }
    }

    static func resolve(_ directory: [UInt8], _ relative: [UInt8]) -> Result<[UInt8], Failure> {
        // The engine opens a relative target before adding it to the cycle set.
        // realpath alone can resolve a file the user cannot read.
        switch acquire(directory, flags: O_DIRECTORY) {
        case .success(let parent):
            return acquire(relative, parent: parent).flatMap { $0.resolvedPath() }
        case .failure(.missing):
            return .failure(.missingDirectory)
        case .failure:
            return .failure(.inaccessibleDirectory)
        }
    }

    private func resolvedPath() -> Result<[UInt8], Failure> {
        var bytes = [UInt8](repeating: 0, count: Int(PATH_MAX))
        while bytes.withUnsafeMutableBytes({ Darwin.fcntl(descriptor, F_GETPATH, $0.baseAddress!) }) < 0 {
            let code = errno
            if code != EINTR { return .failure(Self.failure(code)) }
        }
        guard let end = bytes.firstIndex(of: 0) else { return .failure(.other) }
        return .success(Array(bytes[..<end]))
    }

    private static func acquire(
        _ path: [UInt8], parent: ConfigurationInput? = nil, flags: Int32 = 0
    ) -> Result<ConfigurationInput, Failure> {
        guard !path.isEmpty, !path.contains(0),
              (path.first == UInt8(ascii: "/")) == (parent == nil) else { return .failure(.other) }
        let options = O_RDONLY | O_CLOEXEC | O_NONBLOCK | O_NOCTTY | flags
        var name = path.map { CChar(bitPattern: $0) }
        name.append(0)
        return name.withUnsafeBufferPointer { name in
            var fd: Int32
            repeat {
                fd = Darwin.openat(parent?.descriptor ?? AT_FDCWD, name.baseAddress!, options)
            } while fd < 0 && errno == EINTR
            guard fd >= 0 else { return .failure(failure(errno)) }
            return .success(ConfigurationInput(fd))
        }
    }

    private static func failure(_ code: Int32) -> Failure {
        switch code {
        case ENOENT: .missing
        case EACCES, EPERM: .denied
        default: .other
        }
    }
}
