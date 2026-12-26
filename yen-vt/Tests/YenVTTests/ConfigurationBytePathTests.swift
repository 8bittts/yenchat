import Foundation
import Testing
@testable import YenVT

struct ConfigurationBytePathTests {
    typealias Load = ConfigurationTraversal
    private let root = Array("/cfg/root".utf8)

    private func reader(_ bytes: [UInt8]) -> Load.Reader {
        var chunks = [bytes].makeIterator()
        return { chunks.next() }
    }

    @Test func opaqueOptionalAndLiteralReplacementHaveDistinctIdentities() {
        let opaque: [UInt8] = [47, 255]
        let literal = Array("/\u{fffd}".utf8)
        var input = Array("keybind=x=unbind\nconfig-file=?\"/".utf8)
        input += [255]
        input += Array("\"\nconfig-file=/\u{fffd}\nconfig-file=/".utf8)
        input += [255]
        input += Array("\nkeybind=x=copy".utf8)
        let files = [
            root: input,
            opaque: Array("macos-option-as-alt=bad\nkeybind=x=paste".utf8),
            literal: Array("macos-option-as-alt=right\nkeybind=x=last".utf8)
        ]
        var opened: [[UInt8]] = []
        let load = Load(rootBytes: root,
            resolveRelative: { _, _ in .failure(.missing) }) { path in
            opened.append(path)
            guard let bytes = files[path] else { return .failure(.missing) }
            return .success(reader(bytes))
        }
        #expect(opened == [root, opaque, literal])
        let keys = load.file.entries.filter { $0.key == "keybind" }
        #expect(keys.map(\.value) == ["x=unbind", "x=copy", "x=paste", "x=last"])
        #expect(keys.map(\.origin.source) == ["/cfg/root", "/cfg/root", "bytes:2FFF", "/\u{fffd}"])
        #expect(load.file.entries.filter { $0.key == "config-file" }.map(\.value) == ["/\u{fffd}"])
        #expect(load.file.diagnostics.map(\.origin) == [.init(source: "bytes:2FFF", line: 1)])
        #expect(load.file.optionAsAlt.resolved(layoutID: nil) == .right)
        #expect(load.diagnostics.map(\.issue) == [.cycle("bytes:2FFF")])
        #expect(load.diagnostics.map(\.origin) == [.init(source: "/cfg/root", line: 4)])
    }

    @Test func canonicalOpaqueDirectorySurvivesNestedLexicalFallback() {
        let alias: [UInt8] = [255, 61, 97]
        let directory: [UInt8] = [47, 254]
        let target = directory + Array("/main".utf8)
        let child = directory + Array("/leaf".utf8)
        let files = [
            root: Array("config-file=".utf8) + alias,
            target: Array("config-file=sub/../leaf".utf8),
            child: Array("font-family=Mono".utf8)
        ]
        var bases: [[UInt8]] = []
        var names: [[UInt8]] = []
        let load = Load(rootBytes: root, resolveRelative: { base, name in
            bases.append(base)
            names.append(name)
            return name == alias ? .success(target) : .failure(.missing)
        }) { path in
            guard let bytes = files[path] else { return .failure(.missing) }
            return .success(reader(bytes))
        }
        #expect(bases == [Array("/cfg".utf8), directory])
        #expect(names == [alias, Array("sub/../leaf".utf8)])
        #expect(load.file.entries.last?.value == "Mono")
        #expect(load.file.entries.last?.origin.source == "bytes:2FFE2F6C656166")
        #expect(load.diagnostics.isEmpty)
    }

    @Test func missingOptionalCountsAsVisitAndNULNeverOpens() {
        var input = Array("config-file=?~/".utf8)
        input += [255]
        input += Array("\nconfig-file=/h/".utf8)
        input += [255]
        input += Array("\nconfig-file=bad\0suffix\nk=after".utf8)
        var opened: [[UInt8]] = []
        let load = Load(rootBytes: root, homeBytes: Array("/h".utf8),
            resolveRelative: { _, _ in .failure(.missing) }) { path in
            opened.append(path)
            return path == root ? .success(reader(input)) : .failure(.missing)
        }
        #expect(opened == [root, [47, 104, 47, 255]])
        #expect(load.file.entries.last?.value == "after")
        #expect(load.diagnostics.map(\.issue) == [.unsupportedPathBytes, .cycle("bytes:2F682FFF")])
    }

    @Test func legacyURLReaderStillRejectsOpaqueIncludes() {
        let input = Array("config-file=/".utf8) + [255]
        var opened: [String] = []
        let load = Load(root: URL(string: "file:///cfg/root")!,
            resolveRelative: { _, _ in .failure(.missing) }) { url in
            opened.append(url.path(percentEncoded: false))
            return .success(reader(input))
        }
        #expect(opened == ["/cfg/root"])
        #expect(load.diagnostics.map(\.issue) == [.unsupportedPathBytes])
    }
}
