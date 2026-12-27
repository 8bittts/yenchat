import Darwin
import Foundation
import YenShader

/// `custom-shader` files, translated to Metal source in the order they run.
/// The rules follow Ghostty's src/renderer/shadertoy.zig: one bad file refuses them all.
enum CustomShaders {
    struct File: Equatable, Sendable {
        let path: [UInt8]
        let optional: Bool
    }

    private static let limit = 4 << 20

    static func load(_ files: [File]) async throws -> [String] {
        guard !files.isEmpty else { return [] }
        return try await withCheckedThrowingContinuation { done in
            let thread = Thread { done.resume(with: Result { try files.compactMap(translate) }) }
            // The compiler recurses through an expression, and a worker thread has only 512 KiB.
            thread.stackSize = 16 << 20
            thread.name = "yen.shader"
            thread.start()
        }
    }

    private static func translate(_ file: File) throws -> String? {
        let name = String(decoding: file.path, as: UTF8.self)
        func failure(_ reason: String) -> VTError { .host("custom-shader \(name): \(reason)") }
        let descriptor = file.path.withUnsafeBytes { path in
            withUnsafeTemporaryAllocation(of: CChar.self, capacity: path.count + 1) { buffer in
                buffer.initialize(repeating: 0)
                UnsafeMutableRawBufferPointer(buffer).copyMemory(from: path)
                return open(buffer.baseAddress!, O_RDONLY | O_CLOEXEC)
            }
        }
        guard descriptor >= 0 else {
            if errno == ENOENT && file.optional { return nil }
            throw failure(String(cString: strerror(errno)))
        }
        let handle = FileHandle(fileDescriptor: descriptor, closeOnDealloc: true)
        let source: Data
        do {
            source = try handle.read(upToCount: limit + 1) ?? Data()
        } catch {
            let reason = (error as NSError).underlyingErrors.first ?? error
            throw failure((reason as NSError).domain == NSPOSIXErrorDomain
                ? String(cString: strerror(Int32((reason as NSError).code))) : reason.localizedDescription)
        }
        guard source.count <= limit else { throw failure("larger than 4 MiB") }
        let (translated, text) = try compile(Array(prefix.utf8) + source)
        guard translated else { throw failure(text) }
        return text
    }

    private static func compile(_ glsl: [UInt8]) throws -> (Bool, String) {
        var translated = false
        let result = (glsl + [0]).withUnsafeBufferPointer { bytes in
            bytes.withMemoryRebound(to: CChar.self) { yen_shader_translate($0.baseAddress!, &translated) }
        }
        guard let result else { throw VTError.host("No memory for a custom shader") }
        defer { free(result) }
        return (translated, String(cString: result))
    }

    /// Ghostty's src/renderer/shaders/shadertoy_prefix.glsl without its comments.
    /// The last line numbers the messages by the user's file. tests/790 compares the rest.
    private static let prefix = """
    #version 430 core

    layout(binding = 1, std140) uniform Globals {
        uniform vec3  iResolution;
        uniform float iTime;
        uniform float iTimeDelta;
        uniform float iFrameRate;
        uniform int   iFrame;
        uniform float iChannelTime[4];
        uniform vec3  iChannelResolution[4];
        uniform vec4  iMouse;
        uniform vec4  iDate;
        uniform float iSampleRate;
        uniform vec4  iCurrentCursor;
        uniform vec4  iPreviousCursor;
        uniform vec4  iCurrentCursorColor;
        uniform vec4  iPreviousCursorColor;
        uniform int   iCurrentCursorStyle;
        uniform int   iPreviousCursorStyle;
        uniform int   iCursorVisible;
        uniform float iTimeCursorChange;
        uniform float iTimeFocus;
        uniform int iFocus;
        uniform vec3  iPalette[256];
        uniform vec3  iBackgroundColor;
        uniform vec3  iForegroundColor;
        uniform vec3  iCursorColor;
        uniform vec3  iCursorText;
        uniform vec3  iSelectionForegroundColor;
        uniform vec3  iSelectionBackgroundColor;
    };

    #define CURSORSTYLE_BLOCK        0
    #define CURSORSTYLE_BLOCK_HOLLOW 1
    #define CURSORSTYLE_BAR          2
    #define CURSORSTYLE_UNDERLINE    3
    #define CURSORSTYLE_LOCK         4

    layout(binding = 0) uniform sampler2D iChannel0;

    layout(location = 0) in vec4 gl_FragCoord;
    layout(location = 0) out vec4 _fragColor;

    #define texture2D texture

    void mainImage( out vec4 fragColor, in vec2 fragCoord );
    void main() { mainImage (_fragColor, gl_FragCoord.xy); }

    #line 1

    """
}
