import Foundation
import Testing
@testable import YenVT

struct ConfigurationPathTests {
    @Test func missingRelativeUsesNormalizedBaseButAbsoluteLabelStaysLiteral() {
        let files = [
            "/cfg/root": "config-file=/cfg/a/../child\nconfig-file=/cfg/child",
            "/cfg/a/../child": "keybind=x=unbind\nconfig-file=?\"./missing\"\nconfig-file=?/cfg/missing",
            "/cfg/child": "keybind=x=copy"
        ]
        var calls: [String] = []
        let result = ConfigurationTraversal(root: URL(string: "file:///cfg/root")!,
            resolveRelative: { _, _ in .failure(.missing) }) { url in
            let path = url.path(percentEncoded: false)
            calls.append(path)
            guard let text = files[path] else { return .failure(.missing) }
            var chunks = [Array(text.utf8)].makeIterator()
            return .success { chunks.next() }
        }
        #expect(calls == ["/cfg/root", "/cfg/a/../child", "/cfg/child", "/cfg/missing"])
        #expect(result.file.entries.filter { $0.key == "keybind" }.map(\.origin.source) == ["/cfg/a/../child", "/cfg/child"])
        #expect(result.diagnostics.map(\.issue) == [.cycle("/cfg/missing")])
        #expect(result.diagnostics.map(\.origin) == [.init(source: "/cfg/a/../child", line: 3)])
    }
}

extension ConfigurationPathTests {
    @Test func fallbackCollapsesDotAndClampsAtRoot() {
        for source in ["/cfg/./child", "/cfg/../../child"] {
            let files = [source: "config-file=?../missing\nconfig-file=/missing"]
            var calls: [String] = []
            let load = ConfigurationTraversal(root: URL(string: "file://" + source)!,
                resolveRelative: { _, _ in .failure(.missing) }) { url in
                let label = url.path(percentEncoded: false)
                calls.append(label)
                guard let value = files[label] else { return .failure(.missing) }
                var chunks = [Array(value.utf8)].makeIterator()
                return .success { chunks.next() }
            }
            #expect(calls == [source, "/missing"])
            #expect(load.diagnostics.map(\.issue) == [.cycle("/missing")])
        }
    }

    @Test func absoluteAliasesStayDistinctAndMalformedOptionalDoesNotReachReader() {
        let aliases = ["/virtual/link": "/target/file"]
        let files = [
            "/cfg/root": Array("config-file=?".utf8) + [255] + Array("\nconfig-file=/virtual/link\nconfig-file=/target/file\nconfig-file=?/virtual/link".utf8),
            "/target/file": Array("keybind=x=copy".utf8)
        ]
        var calls: [String] = []
        let load = ConfigurationTraversal(root: URL(string: "file:///cfg/root")!,
            resolveRelative: { _, _ in .failure(.missing) }) { url in
            let label = url.path(percentEncoded: false)
            calls.append(label)
            guard let bytes = files[aliases[label] ?? label] else { return .failure(.missing) }
            var chunks = [bytes].makeIterator()
            return .success { chunks.next() }
        }
        #expect(calls == ["/cfg/root", "/virtual/link", "/target/file"])
        #expect(load.file.entries.filter { $0.key == "keybind" }.map(\.origin.source) == ["/virtual/link", "/target/file"])
        #expect(load.diagnostics.map(\.issue) == [.unsupportedPathBytes, .cycle("/virtual/link")])
        #expect(load.diagnostics.map(\.origin.line) == [1, 4])
    }
}
