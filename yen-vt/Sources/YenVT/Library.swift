// Process-wide library setup (guide-images: install the PNG decoder once at
// startup, before another thread uses the library) and the version check the
// stability page asks for at program start.
import Accelerate
import CoreGraphics
import Foundation
import GhosttyVt
import ImageIO

public enum VTLibrary {
    /// The release this package is declared against in yen-vt/vt-inputs.json.
    public static let pinnedVersion = VTRelease.version

    /// The version string of the linked library.
    public static var linkedVersion: String { String(cString: ghostty_version()) }

    /// The header version this package compiled against.
    public static var headerVersion: String { GHOSTTY_VT_VERSION }

    /// Install the process-global hooks exactly once. `Pane.init` calls this
    /// before it creates a terminal, so no other thread uses the library yet.
    public static func bootstrap() throws {
        try bootstrapResult.get()
    }

    private static let bootstrapResult: Result<Void, VTError> = {
        do {
            try checkCompatibility()
            let decoder: GhosttySysDecodePngFn = decodePNG
            try vt(ghostty_sys_set(GHOSTTY_SYS_OPT_DECODE_PNG, unsafeBitCast(decoder, to: UnsafeRawPointer.self)),
                   "sys_set(DECODE_PNG)")
            return .success(())
        } catch let error as VTError {
            return .failure(error)
        } catch {
            return .failure(.host("\(error)"))
        }
    }()

    /// The stability page's rule: the major versions match and the linked
    /// minor is at least the header's. The pinned version must match too.
    public static func checkCompatibility() throws {
        var major = 0
        var minor = 0
        try vt(ghostty_build_info(GHOSTTY_BUILD_INFO_VERSION_MAJOR, &major), "build_info(MAJOR)")
        try vt(ghostty_build_info(GHOSTTY_BUILD_INFO_VERSION_MINOR, &minor), "build_info(MINOR)")
        guard major == Int(GHOSTTY_VT_VERSION_MAJOR), minor >= Int(GHOSTTY_VT_VERSION_MINOR) else {
            throw VTError.host("The linked VT library \(major).\(minor) cannot serve headers \(headerVersion)")
        }
        guard linkedVersion == pinnedVersion else {
            throw VTError.host("linked version is \(linkedVersion), the package pins \(pinnedVersion)")
        }
        guard headerVersion == pinnedVersion else {
            throw VTError.host("headers are \(headerVersion), the package pins \(pinnedVersion)")
        }
    }

    /// Whether a build-info feature is compiled in.
    public static func feature(_ key: GhosttyBuildInfo) throws -> Bool {
        var on = false
        try vt(ghostty_build_info(key, &on), "build_info")
        return on
    }
}

/// The PNG decoder the library calls for Kitty images (sys.h): decode with
/// ImageIO into 8-bit RGBA with straight alpha, rows from the top-left with no padding, in memory
/// from the allocator the library passes.
private let decodePNG: GhosttySysDecodePngFn = { _, allocator, data, len, out in
    guard let data, let out, len > 0 else { return false }
    let bytes = Data(bytes: data, count: len)
    guard let source = CGImageSourceCreateWithData(bytes as CFData, nil),
          let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else { return false }
    let width = image.width
    let height = image.height
    let size = width * height * 4
    guard size > 0, let buffer = ghostty_alloc(allocator, size) else { return false }
    // A bitmap context can only hold multiplied colors.
    var pixels = vImage_Buffer(data: buffer, height: vImagePixelCount(height), width: vImagePixelCount(width),
                               rowBytes: width * 4)
    guard var format = vImage_CGImageFormat(bitsPerComponent: 8, bitsPerPixel: 32,
                                            colorSpace: CGColorSpace(name: CGColorSpace.sRGB)!,
                                            bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.last.rawValue)),
          vImageBuffer_InitWithCGImage(&pixels, &format, nil, image, vImage_Flags(kvImageNoAllocate)) == kvImageNoError else {
        ghostty_free(allocator, buffer, size)
        return false
    }
    out.pointee = GhosttySysImage(width: UInt32(width), height: UInt32(height), data: buffer, data_len: size)
    return true
}
