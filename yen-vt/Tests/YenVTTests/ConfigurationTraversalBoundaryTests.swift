import Foundation
import Testing
@testable import YenVT

struct ConfigurationTraversalBoundaryTests {
    typealias Load = ConfigurationTraversal

    private func reader(_ bytes: [UInt8]) -> Load.Reader {
        var chunks = [bytes].makeIterator()
        return { chunks.next() }
    }

    @Test func homeExpansionUsesMacOSByteCapacityBeforeOpeningEvenWhenOptional() {
        let root = Array("/root".utf8)
        let home = Array("/h".utf8)
        let suffix = Array(repeating: UInt8(ascii: "x"), count: 1021)
        let exact = home + [47] + suffix
        var input = Array("config-file=?~/".utf8) + suffix
        input += Array("\nconfig-file=?~/".utf8) + suffix
        input += [255]
        input += Array("\nconfig-file=/next".utf8)
        var opened: [[UInt8]] = []
        let load = Load(rootBytes: root, homeBytes: home,
            resolveRelative: { _, _ in .failure(.missing) }) { path in
            opened.append(path)
            if path == root { return .success(reader(input)) }
            if path == Array("/next".utf8) { return .success(reader(Array("k=next".utf8))) }
            return .failure(.missing)
        }
        #expect(exact.count == 1024)
        #expect(opened.map(\.count) == [5, 1024, 5])
        #expect(opened.contains(exact))
        #expect(load.diagnostics.map(\.origin) == [.init(source: "/root", line: 2)])
        #expect(load.file.entries.last?.value == "next")
    }

    @Test func dirnameTrimsTheSeparatorRunWithoutChangingOpaqueSourceIdentity() {
        let root = Array("/root".utf8)
        let directory: [UInt8] = [47, 255]
        let child = directory + Array("///child".utf8)
        let leaf = Array("/leaf".utf8)
        let files = [
            root: Array("config-file=".utf8) + child,
            child: Array("k=child\nconfig-file=leaf".utf8),
            leaf: Array("k=leaf".utf8)
        ]
        var bases: [[UInt8]] = []
        let load = Load(rootBytes: root, resolveRelative: { base, name in
            bases.append(base)
            guard base == directory, name == Array("leaf".utf8) else { return .failure(.denied) }
            return .success(leaf)
        }) { path in
            guard let input = files[path] else { return .failure(.missing) }
            return .success(reader(input))
        }
        #expect(bases == [directory])
        let entries = load.file.entries.filter { $0.key == "k" }
        #expect(entries.map(\.origin.source) == ["bytes:2FFF2F2F2F6368696C64", "/leaf"])
        #expect(load.diagnostics.isEmpty)
    }

    @Test func failedReadKeepsCompleteIncludeAndAttemptIdentity() {
        let root = Array("/root".utf8)
        let a = Array("/a".utf8)
        let b = Array("/b".utf8)
        var opened: [[UInt8]] = []
        let load = Load(rootBytes: root,
            resolveRelative: { _, _ in .failure(.missing) }) { path in
            opened.append(path)
            if path == root {
                return .success(reader(Array("config-file=?/a\nconfig-file=/a".utf8)))
            }
            if path == a {
                var first = true
                return .success {
                    guard first else { throw Load.Failure.denied }
                    first = false
                    return Array("config-file=/b\nconfig-file=/partial".utf8)
                }
            }
            return .success(reader(Array("k=done".utf8)))
        }
        #expect(opened == [root, a, b])
        #expect(load.file.entries.last?.value == "done")
        #expect(load.diagnostics.map(\.issue) == [.readFailure, .cycle("/a")])
        #expect(load.diagnostics.map(\.origin) == [.init(source: "/a", line: 2), .init(source: "/root", line: 2)])
    }
}

extension ConfigurationTraversalBoundaryTests {
    @Test func unsupportedURLIncludeStillOccupiesItsSlotAfterAChildReset() {
        var child = Array("config-file=\nconfig-file=?/".utf8)
        child += [255]
        child += Array("\nconfig-file=/keep".utf8)
        let files = [
            "/root": Array("config-file=/child\nconfig-file=/discard".utf8),
            "/child": child,
            "/keep": Array("k=kept".utf8)
        ]
        var opened: [String] = []
        let load = Load(root: URL(string: "file:///root")!,
            resolveRelative: { _, _ in .failure(.missing) }) { url in
            let path = url.path(percentEncoded: false)
            opened.append(path)
            guard let bytes = files[path] else { return .failure(.missing) }
            return .success(reader(bytes))
        }
        #expect(opened == ["/root", "/child", "/keep"])
        #expect(load.diagnostics.map(\.issue) == [.unsupportedPathBytes])
        #expect(load.diagnostics.map(\.origin) == [.init(source: "/child", line: 2)])
        #expect(load.file.entries.last?.value == "kept")
    }
}

extension ConfigurationTraversalBoundaryTests {
    @Test func oversizedAbsoluteReachesOpenerOnceAndOptionalDoesNotHideRejection() {
        let root = Array("/root".utf8)
        let long = [UInt8(ascii: "/")] + Array(repeating: UInt8(ascii: "x"), count: 1024)
        var input = Array("config-file=?".utf8) + long
        input += Array("\nconfig-file=".utf8) + long
        var opened: [[UInt8]] = []
        let load = Load(rootBytes: root,
            resolveRelative: { _, _ in .failure(.missing) }) { path in
            opened.append(path)
            if path == root { return .success(reader(input)) }
            return .failure(.other)
        }
        let label = String(decoding: long, as: UTF8.self)
        #expect(opened == [root, long])
        #expect(load.diagnostics.map(\.issue) == [.open(label, .other), .cycle(label)])
        #expect(load.diagnostics.map(\.origin.line) == [1, 2])
    }

    @Test func emptyOptionalNamesTakeNoSlotButRejectedNULTakesOneAfterReset() {
        let root = Array("/root".utf8)
        let first = Array("/first".utf8)
        let child = Array("/child".utf8)
        let keep = Array("/keep".utf8)
        let input = "config-file=\nconfig-file=?\nconfig-file=?\"\"\nconfig-file=bad\0name\nconfig-file=/skip\nconfig-file=/keep"
        let files = [
            root: Array("config-file=/first\nconfig-file=/child\nconfig-file=/discard".utf8),
            first: [UInt8](),
            child: Array(input.utf8),
            keep: Array("k=kept".utf8)
        ]
        var opened: [[UInt8]] = []
        let load = Load(rootBytes: root, resolveRelative: { _, _ in
            Issue.record("An empty or NUL-containing name reached resolution")
            return .failure(.denied)
        }) { path in
            opened.append(path)
            guard let bytes = files[path] else { return .failure(.missing) }
            return .success(reader(bytes))
        }
        #expect(opened == [root, first, child, keep])
        #expect(load.diagnostics.map(\.issue) == [.unsupportedPathBytes])
        #expect(load.diagnostics.map(\.origin) == [.init(source: "/child", line: 4)])
        #expect(load.file.entries.last?.value == "kept")
    }
}
