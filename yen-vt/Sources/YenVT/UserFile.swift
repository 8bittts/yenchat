import Darwin
import Foundation

/// A file that the configuration names. A path is bytes, not always UTF-8.
struct UserFile {
    struct Failure: Error {
        let reason: String
        var missing = false
    }

    static func read(_ path: [UInt8], limit: Int, named size: String) throws(Failure) -> Data {
        let descriptor = path.withUnsafeBytes { path in
            withUnsafeTemporaryAllocation(of: CChar.self, capacity: path.count + 1) { buffer in
                buffer.initialize(repeating: 0)
                UnsafeMutableRawBufferPointer(buffer).copyMemory(from: path)
                return open(buffer.baseAddress!, O_RDONLY | O_CLOEXEC)
            }
        }
        guard descriptor >= 0 else {
            let code = errno
            throw Failure(reason: String(cString: strerror(code)), missing: code == ENOENT)
        }
        let handle = FileHandle(fileDescriptor: descriptor, closeOnDealloc: true)
        do {
            let data = try handle.read(upToCount: limit + 1) ?? Data()
            guard data.count <= limit else { throw Failure(reason: "larger than \(size)") }
            return data
        } catch let failure as Failure {
            throw failure
        } catch {
            let cause = ((error as NSError).underlyingErrors.first ?? error) as NSError
            throw Failure(reason: cause.domain == NSPOSIXErrorDomain
                ? String(cString: strerror(Int32(cause.code))) : cause.localizedDescription)
        }
    }
}
