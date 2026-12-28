import Foundation
import Testing
@testable import YenVT

/// The rules of src/renderer/shadertoy.zig loadFromFiles and loadFromFile.
struct CustomShaderFileTests {
    private let folder: URL

    init() throws {
        let root = try #require(ProcessInfo.processInfo.environment["YEN_VT_SCRATCH"])
        folder = URL(fileURLWithPath: root).appendingPathComponent("shaders-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    }

    private func file(_ name: String, _ text: String?, optional: Bool = false) throws -> CustomShaders.File {
        let url = folder.appendingPathComponent(name)
        if let text { try Data(text.utf8).write(to: url) }
        return .init(path: Array(url.path.utf8), optional: optional)
    }

    private func fill(_ value: String) -> String {
        "void mainImage(out vec4 fragColor, in vec2 fragCoord) { fragColor = vec4(\(value)); }"
    }

    private func failure(_ files: [CustomShaders.File]) async -> String? {
        do {
            _ = try await CustomShaders.load(files)
            return nil
        } catch { return String(describing: error) }
    }

    @Test func shadersKeepTheOrderOfTheConfiguration() async throws {
        let files = [try file("a", fill("0.125")), try file("b", fill("0.25")), try file("a", fill("0.125"))]
        let sources = try await CustomShaders.load(files)
        #expect(sources.count == 3)
        #expect(sources[0].contains("0.125") && sources[1].contains("0.25"))
        #expect(sources[0] == sources[2])
        #expect(try await CustomShaders.load([]).isEmpty)
    }

    @Test func onlyAMissingOptionalFileIsSkipped() async throws {
        let good = try file("good", fill("1.0"))
        let absent = try file("absent", nil, optional: true)
        #expect(try await CustomShaders.load([absent, good]).count == 1)
        #expect(await failure([good, try file("needed", nil)])?.hasSuffix("/needed: No such file or directory") == true)
        let broken = try file("broken", "void mainImage(", optional: true)
        #expect(await failure([good, broken])?.contains("/broken: ERROR: ") == true)
        let second = try file("second", "// first line\nvoid mainImage(out vec4 c, in vec2 p) { c = missing; }")
        #expect(await failure([second])?.contains("ERROR: 0:2: 'missing' : undeclared identifier") == true)
        let directory = CustomShaders.File(path: Array(folder.path.utf8), optional: true)
        #expect(await failure([directory])?.hasSuffix(": Is a directory") == true)
    }

    @Test func aFileMayHoldFourMebibytes() async throws {
        let shader = fill("1.0") + "\n"
        let limit = 4 << 20
        let full = shader + String(repeating: " ", count: limit - shader.utf8.count)
        #expect(try await CustomShaders.load([try file("full", full)]).count == 1)
        #expect(await failure([try file("over", full + " ")])?.hasSuffix("/over: larger than 4 MiB") == true)
    }

    /// The compiler recurses once per term. A sum of 30,000 terms overflows the 16 MiB stack that Ghostty gives it.
    @Test func aDeepExpressionCompiles() async throws {
        let sum = Array(repeating: "iTime", count: 100_000).joined(separator: "+")
        #expect(try await CustomShaders.load([try file("deep", fill(sum))]).count == 1)
    }

    /// A shader comes from a stranger, so no file may end the app. Each of these is smaller than 4 MiB.
    private enum Flood: String, CaseIterable {
        case sum, condition, doubled, doubledCondition, nested

        var text: (before: String, value: String) {
            switch self {
            case .sum: ("", String(repeating: "iTime+", count: 600_000) + "iTime")
            case .condition: ("#if " + String(repeating: "!", count: 2_000_000) + "1\n#endif", "1.0")
            case .doubled: (Self.doubled("iTime", "+"), "m40")
            case .doubledCondition: (Self.doubled("!", " ") + "#if m40 1\n#endif", "1.0")
            case .nested: ("#define f(x) x", String(repeating: "f(", count: 20_000) + "1.0" + String(repeating: ")", count: 20_000))
            }
        }

        private static func doubled(_ first: String, _ separator: String) -> String {
            "#define m0 \(first)\n" + (0..<40).map { "#define m\($0 + 1) m\($0)\(separator)m\($0)\n" }.joined()
        }
    }

    @Test(arguments: Flood.allCases)
    private func aFileWithTooManyTokensIsRefused(_ flood: Flood) async throws {
        let (before, value) = flood.text
        let error = try #require(await failure([try file(flood.rawValue, before + "\n" + fill(value))]))
        #expect(error.contains("/\(flood.rawValue): ERROR: 0:"), "\(error)")
        #expect(error.contains("more than 262144 tokens after macro expansion"), "\(error)")
    }

    /// The compiler writes out the comparison of every element.
    @Test func aFileThatNeedsTooMuchMemoryIsRefused() async throws {
        let large = "void mainImage(out vec4 c, in vec2 p) { float a[100000000], b[100000000]; c = vec4(a == b); }"
        #expect(await failure([try file("large", large)])?.hasSuffix("/large: needs more than 1 GiB of memory") == true)
        #expect(try await CustomShaders.load([try file("next", fill("1.0"))]).count == 1)
    }

    @Test func everyDocumentedUniformIsDeclared() async throws {
        let shader = """
        void mainImage(out vec4 fragColor, in vec2 fragCoord) {
            vec3 v = iResolution + iChannelResolution[0] + iPalette[255] + iBackgroundColor + iForegroundColor
                + iCursorColor + iCursorText + iSelectionForegroundColor + iSelectionBackgroundColor;
            vec4 w = iMouse + iDate + iCurrentCursor + iPreviousCursor + iCurrentCursorColor + iPreviousCursorColor;
            float f = iTime + iTimeDelta + iFrameRate + iChannelTime[3] + iSampleRate + iTimeCursorChange + iTimeFocus;
            int i = iFrame + iCurrentCursorStyle + iPreviousCursorStyle + iCursorVisible + iFocus
                + CURSORSTYLE_BLOCK + CURSORSTYLE_BLOCK_HOLLOW + CURSORSTYLE_BAR + CURSORSTYLE_UNDERLINE + CURSORSTYLE_LOCK;
            fragColor = texture2D(iChannel0, fragCoord / iResolution.xy) + vec4(v, f) + w + vec4(float(i));
        }
        """
        #expect(try await CustomShaders.load([try file("all", shader)]).count == 1)
    }
}
