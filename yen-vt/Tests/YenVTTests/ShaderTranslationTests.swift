import Foundation
import Testing
import YenShader

struct ShaderTranslationTests {
    private func translate(_ glsl: String) throws -> (done: Bool, text: String) {
        var done = false
        let text = try #require(yen_shader_translate(glsl, &done))
        defer { free(text) }
        return (done, String(cString: text))
    }

    /// The uniform block stays at buffer 1 and the terminal at texture 0 (shadertoy.zig:378).
    @Test func completeShaderBecomesMetalSource() throws {
        let result = try translate("""
            #version 430 core
            layout(binding = 1, std140) uniform Globals { vec3 iResolution; };
            layout(binding = 0) uniform sampler2D iChannel0;
            layout(location = 0) out vec4 color;
            void main() { color = texture(iChannel0, gl_FragCoord.xy / iResolution.xy); }
            """)
        #expect(result.done)
        #expect(result.text.contains("fragment main0_out main0("))
        #expect(result.text.contains("constant Globals& _"))
        #expect(result.text.contains("[[buffer(1)]]"))
        #expect(result.text.contains("[[texture(0)]]"))
        #expect(result.text.contains("[[sampler(0)]]"))
    }

    @Test func brokenShaderReturnsTheCompilerMessage() throws {
        let result = try translate("#version 430 core\nvoid main() {\n    missing();\n}\n")
        #expect(!result.done)
        #expect(result.text.contains("ERROR: 0:3: 'missing' : no matching overloaded function found"))
    }

    @Test func translationWorksOnSeveralThreadsAtOnce() async throws {
        let source = "#version 430 core\nlayout(location = 0) out vec4 c;\nvoid main() { c = vec4(1.0); }\n"
        let first = try translate(source)
        #expect(first.done)
        await withTaskGroup(of: String?.self) { group in
            for _ in 0..<16 { group.addTask { try? translate(source).text } }
            for await text in group { #expect(text == first.text) }
        }
    }
}
