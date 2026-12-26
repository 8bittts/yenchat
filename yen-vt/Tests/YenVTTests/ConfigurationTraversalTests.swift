import Foundation
import Testing
@testable import YenVT

struct ConfigurationTraversalTests {
    typealias Load = ConfigurationTraversal
    private func url(_ path: String) -> URL { URL(filePath: path, directoryHint: .notDirectory) }

    private func run(_ files: [String: String], home: URL? = nil) -> (Load, [String]) {
        var calls: [String] = []
        let result = Load(root: url("/cfg/root"), home: home,
            resolveRelative: { _, _ in .failure(.missing) }) { url in
            let path = url.path(percentEncoded: false)
            calls.append(path)
            guard let text = files[path] else { return .failure(path == "/denied" ? .denied : .missing) }
            var chunks = [Array(text.utf8)].makeIterator()
            return .success { chunks.next() }
        }
        return (result, calls)
    }

    @Test func parentsThenSiblingsThenGrandchildren() {
        let (load, calls) = run([
            "/cfg/root": "config-file=sub/a\nconfig-file=/b\nmacos-option-as-alt=left\nkeybind=x=unbind",
            "/cfg/sub/a": "config-file=../c #1\nkeybind=x=copy\nfont-feature=+liga",
            "/b": "macos-option-as-alt=bad\nkeybind=x=paste\nfont-feature=",
            "/cfg/c #1": "keybind=x=last\nmacos-option-as-alt=right\nfont-feature=-calt"
        ])
        #expect(calls == ["/cfg/root", "/cfg/sub/a", "/b", "/cfg/c #1"])
        let file = load.file
        #expect(file.entries.filter { $0.key == "keybind" }.map(\.value) == ["x=unbind", "x=copy", "x=paste", "x=last"])
        #expect(file.entries.filter { $0.key == "config-file" }.count == 3)
        #expect(file.optionAsAlt.resolved(layoutID: nil) == .right)
        #expect(file.fontFeatures.resolved(includingDefaults: false).map(\.tag) == [Array("calt".utf8)])
        #expect(file.diagnostics.map(\.origin) == [.init(source: "/b", line: 1)])
        #expect(load.diagnostics.isEmpty)
    }

    @Test func optionalOnlySuppressesMissingAndFailedAttemptsCount() {
        let (load, calls) = run([
            "/cfg/root": "config-file=\"?gone\"\nconfig-file=./gone\nconfig-file=?/denied\nconfig-file=missing\nconfig-file=ok",
            "/cfg/ok": "k=yes"
        ])
        #expect(calls == ["/cfg/root", "/cfg/gone", "/denied", "/cfg/missing", "/cfg/ok"])
        #expect(load.diagnostics.map(\.issue) == [.cycle("/cfg/gone"), .open("/denied", .denied), .open("/cfg/missing", .missing)])
        #expect(load.diagnostics.map(\.origin.line) == [2, 3, 4])
        #expect(load.file.entries.last?.value == "yes")
    }

    @Test func rootIsOutsideVisitedSetAndDiamondIsACycle() {
        let (load, calls) = run([
            "/cfg/root": "k=R\nconfig-file=a\nconfig-file=b",
            "/cfg/a": "config-file=root\nconfig-file=shared",
            "/cfg/b": "config-file=./shared",
            "/cfg/shared": "k=S"
        ])
        #expect(calls == ["/cfg/root", "/cfg/a", "/cfg/b", "/cfg/root", "/cfg/shared"])
        #expect(load.file.entries.filter { $0.key == "k" }.map(\.value) == ["R", "R", "S"])
        #expect(load.diagnostics.map(\.issue) == [.cycle("/cfg/shared"), .cycle("/cfg/a"), .cycle("/cfg/b")])
    }

    @Test func emptyResetsButBareAndEmptyOptionalDoNot() {
        let (load, calls) = run([
            "/cfg/root": "config-file=old\nconfig-file=\"\"\nconfig-file=~/a\nconfig-file\nconfig-file=?\nconfig-file=?\"a b\"",
            "/home/a": "k=1", "/cfg/a b": "k=2"
        ], home: url("/home"))
        #expect(calls == ["/cfg/root", "/home/a", "/cfg/a b"])
        #expect(load.diagnostics.map(\.issue) == [.valueRequired])
        #expect(load.diagnostics.first?.origin.line == 4)
    }

    @Test func childResetKeepsPinnedQueueIndex() {
        let (_, calls) = run([
            "/cfg/root": "config-file=a\nconfig-file=b",
            "/cfg/a": "config-file=\nconfig-file=first\nconfig-file=second",
            "/cfg/second": "k=2"
        ])
        #expect(calls == ["/cfg/root", "/cfg/a", "/cfg/second"])
    }

    @Test func rawPathNeverBecomesReplacementTextAndReadFailureDropsOnlyPartialLine() {
        var calls: [String] = []
        let load = Load(root: url("/cfg/root"),
            resolveRelative: { _, _ in .failure(.missing) }) { url in
            let path = url.path(percentEncoded: false)
            calls.append(path)
            if path == "/cfg/root" {
                var chunks = [Array("config-file=?bad".utf8) + [255], Array("\nconfig-file=?a\nconfig-file=b".utf8)].makeIterator()
                return .success { chunks.next() }
            }
            if path == "/cfg/a" {
                var first = true
                return .success {
                    guard first else { throw Load.Failure.denied }
                    first = false
                    return Array("k=keep\nk=partial".utf8)
                }
            }
            var chunks = [Array("k=last".utf8)].makeIterator()
            return .success { chunks.next() }
        }
        #expect(calls == ["/cfg/root", "/cfg/a", "/cfg/b"])
        #expect(load.file.entries.filter { $0.key == "k" }.map(\.value) == ["keep", "last"])
        #expect(load.diagnostics.map(\.issue) == [.unsupportedPathBytes, .readFailure])
        #expect(load.diagnostics.map(\.origin) == [.init(source: "/cfg/root", line: 1), .init(source: "/cfg/a", line: 2)])
    }
}

extension ConfigurationTraversalTests {
    @Test func invalidRootAndMissingHomeNeverConsultTheHost() {
        let bad = Load(root: URL(string: "file:relative")!,
            resolveRelative: { _, _ in .failure(.missing) }) { _ in
            Issue.record("A relative root reached the reader")
            return .failure(.missing)
        }
        #expect(bad.diagnostics.map(\.issue) == [.invalidURL])
        let (load, calls) = run(["/cfg/root": "config-file=?~/one\nconfig-file=?missing\nx=ok"])
        #expect(calls == ["/cfg/root", "/cfg/missing"])
        #expect(load.diagnostics.map(\.issue) == [.homeUnavailable])
        #expect(load.file.entries.last?.value == "ok")
    }

    @Test func pathIdentityUsesBytesAndPreservesAbsoluteSpelling() {
        let (load, calls) = run([
            "/cfg/root": "config-file=/a/../b\nconfig-file=/b\nconfig-file=é\nconfig-file=e\u{301}\nconfig-file=%2F",
            "/a/../b": "", "/b": "", "/cfg/é": "", "/cfg/%2F": ""
        ])
        let expected = ["/cfg/root", "/a/../b", "/b", "/cfg/é", "/cfg/e\u{301}", "/cfg/%2F"]
        #expect(calls.map { Array($0.utf8) } == expected.map { Array($0.utf8) })
        #expect(load.diagnostics.isEmpty)
    }
}
