import Foundation
import Testing
@testable import YenVT

struct ConfigurationResolverTests {
    typealias Load = ConfigurationTraversal

    private func run(
        _ root: [UInt8], files: [String: String] = [:],
        resolve: Load.Resolver
    ) -> (Load, [String]) {
        var opened: [String] = []
        let load = Load(root: URL(string: "file:///cfg/root")!, home: URL(string: "file:///home")!,
                        resolveRelative: resolve) { url in
            let label = url.path(percentEncoded: false)
            opened.append(label)
            let bytes: [UInt8]
            if label == "/cfg/root" {
                bytes = root
            } else if let text = files[label] {
                bytes = Array(text.utf8)
            } else {
                return .failure(.missing)
            }
            var chunks = [bytes].makeIterator()
            return .success { chunks.next() }
        }
        return (load, opened)
    }

    @Test func canonicalIdentityPrecedesCycleCheckAndBecomesChildBase() {
        let root = "config-file=?\"link/../theme\"\nconfig-file=alias\nkeybind=x=unbind"
        let files = ["/actual/theme": "config-file=child\nkeybind=x=copy", "/actual/child": "keybind=x=paste"]
        var resolutions: [String] = []
        let (load, opened) = run(Array(root.utf8), files: files) { base, name in
            resolutions.append(base + "|" + name)
            return .success(name == "child" ? "/actual/child" : "/actual/theme")
        }
        #expect(resolutions == ["/cfg|link/../theme", "/cfg|alias", "/actual|child"])
        #expect(opened == ["/cfg/root", "/actual/theme", "/actual/child"])
        let keys = load.file.entries.filter { $0.key == "keybind" }
        #expect(keys.map(\.origin.source) == opened)
        #expect(keys.map(\.value) == ["x=unbind", "x=copy", "x=paste"])
        #expect(load.diagnostics.map(\.issue) == [.cycle("/actual/theme")])
        #expect(load.diagnostics.map(\.origin) == [.init(source: "/cfg/root", line: 2)])
    }

    @Test func selfAliasReplaysRootExactlyOnce() {
        let (load, opened) = run(Array("k=keep\nconfig-file=self".utf8)) { _, _ in .success("/cfg/root") }
        #expect(opened == ["/cfg/root", "/cfg/root"])
        #expect(load.file.entries.filter { $0.key == "k" }.count == 2)
        #expect(load.diagnostics.map(\.issue) == [.cycle("/cfg/root")])
    }

    @Test func onlyMissingFallsBackAndOptionalDoesNotHideResolutionFailure() {
        let root = "config-file=?a/../gone\nconfig-file=/cfg/gone\nconfig-file=?blocked\nconfig-file=bad\nconfig-file=ok"
        let (load, opened) = run(Array(root.utf8), files: ["/ok": "k=ok"]) { _, name in
            switch name {
            case "blocked": return .failure(.denied)
            case "bad": return .success("relative")
            case "ok": return .success("/ok")
            default: return .failure(.missing)
            }
        }
        #expect(opened == ["/cfg/root", "/cfg/gone", "/ok"])
        #expect(load.diagnostics.map(\.issue) == [.resolve("blocked", .denied), .invalidURL, .cycle("/cfg/gone")])
        #expect(load.diagnostics.map(\.origin.line) == [3, 4, 2])
        #expect(load.file.entries.last?.value == "ok")
    }

    @Test func resetDiscardsPendingResolutionAndAbsoluteHomeAndOpaqueBytesBypassIt() {
        var root = Array("config-file=discard\nconfig-file=\nconfig-file=?".utf8)
        root.append(0xff)
        root += Array("\nconfig-file=/a/../b\nconfig-file=~/x/../y\nconfig-file=~other/z".utf8)
        var names: [String] = []
        let files = ["/a/../b": "", "/home/x/../y": "", "/other": ""]
        let (load, opened) = run(root, files: files) { _, name in
            names.append(name)
            return .success("/other")
        }
        #expect(names == ["~other/z"])
        #expect(opened == ["/cfg/root", "/a/../b", "/home/x/../y", "/other"])
        #expect(load.diagnostics.map(\.issue) == [.unsupportedPathBytes])
        #expect(load.diagnostics.first?.origin.line == 3)
    }

    @Test func failedResolutionRetainsItsQueueSlotAfterChildReset() {
        let files = ["/a": "config-file=\nconfig-file=blocked\nconfig-file=ok", "/ok": "k=yes"]
        let (load, opened) = run(Array("config-file=/a".utf8), files: files) { _, name in
            name == "blocked" ? .failure(.denied) : .success("/ok")
        }
        #expect(opened == ["/cfg/root", "/a", "/ok"])
        #expect(load.diagnostics.map(\.issue) == [.resolve("blocked", .denied)])
    }
}
