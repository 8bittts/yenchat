import GhosttyVt
import Testing
@testable import YenVT

struct BindingSurvivalTests {
    private let a = KeyInput(key: GHOSTTY_KEY_A, text: "a", unshifted: 97)
    private let b = KeyInput(key: GHOSTTY_KEY_B, text: "b", unshifted: 98)
    private let c = KeyInput(key: GHOSTTY_KEY_C, text: "c", unshifted: 99)

    private func settings(_ last: String) throws -> ConfigurationBindings {
        let lines = "keybind=clear\nkeybind=a>b=close_tab:other\nkeybind=" + last
        let bindings = ConfigurationBindings(ConfigurationFile(lines, source: "sequence"))
        try #require(bindings.diagnostics.isEmpty)
        return bindings
    }

    @Test func closeOtherTabsKeepsThePrefixUntilAFollowingBindingDrainsIt() throws {
        for dispatch in [true, false] {
            for pass in [true, false] {
                let config = try settings(pass ? "unconsumed:c=reset" : "c=reset")
                var keys = BindingSequence(config)
                func resolve(_ stroke: KeyInput, _ action: String? = nil) throws -> BindingResolution {
                    if !dispatch { return try keys.resolve(stroke, results: action == nil ? [] : [.performed]) }
                    var called: [String] = []
                    let result = try keys.dispatch(stroke) { item, _ in
                        called.append(item.name)
                        return .performed
                    }
                    #expect(called == (action.map { [$0] } ?? []))
                    return result
                }
                let leader = try resolve(a)
                try #require(leader == BindingResolution(.consumed, prefix: .extend))
                let closing = try resolve(b, "close_tab")
                try #require(closing == BindingResolution(.closed, performed: true))
                #expect(!keys.isActive)
                var release = b
                release.action = .release
                release.text = ""
                #expect(try resolve(release) == BindingResolution(.proceed))
                #expect(try resolve(b) == BindingResolution(.proceed))
                let effect: BindingResolution.Effect = pass ? .proceed : .consumed
                #expect(try resolve(c, "reset") == BindingResolution(effect, performed: true, prefix: pass ? .flush : .drop))
                #expect(try resolve(c, "reset") == BindingResolution(effect, performed: true))
            }
        }
    }

    @Test func pendingBytesReachTheSurvivingPaneBeforeTheNextKey() throws {
        var keys = BindingSequence(try settings("unconsumed:c=reset"))
        let pane = try readyHexPane("")
        defer { #expect(pane.close() != nil) }
        var queue: [KeyInput] = []
        let marker = KeyInput(key: GHOSTTY_KEY_X, text: "x", unshifted: 120)
        for event in [a, b, b, c, marker] {
            let result = try keys.dispatch(event) { _, _ in .performed }
            switch result.prefix {
            case .none: break
            case .extend: queue.append(event)
            case .drop: queue.removeAll()
            case .flush:
                for key in queue { try pane.send(key: key) }
                queue.removeAll()
            }
            if result.effect == .proceed { try pane.send(key: event) }
        }
        try #require(try waitUntil { try pane.hexScreen().hasSuffix(hex("x")) })
        #expect(try pane.hexScreen() == hex("bacx"))
        #expect(queue.isEmpty)
    }

    @Test func nestedCloseLeavesTheBytesForTheOuterBinding() throws {
        let config = try settings("""
        unconsumed:a>b=reset
        keybind=c=close_tab:other
        """)
        var keys = BindingSequence(config)
        let start = try keys.resolve(a)
        try #require(start.prefix == .extend)
        var nested: BindingResolution?
        let result = try keys.dispatch(b) { _, cursor in
            nested = try? cursor.resolve(c, results: [.performed])
            return .performed
        }
        #expect(nested == BindingResolution(.closed, performed: true))
        #expect(result == BindingResolution(.proceed, performed: true, prefix: .flush))
        #expect(try keys.resolve(b) == BindingResolution(.proceed))
    }

    @Test func replacementAndCancelClearTheQueueAfterClosingAnotherTab() throws {
        let config = try settings("unconsumed:c=reset")
        for reload in [true, false] {
            var keys = BindingSequence(config)
            _ = try keys.resolve(a)
            let close = try keys.resolve(b, results: [.performed])
            try #require(close.effect == .closed)
            if reload { keys.reload(config) } else { keys.cancel() }
            #expect(try keys.resolve(c, results: [.performed]) == BindingResolution(.proceed, performed: true))
        }
    }

    @Test func aSecondLeaderSharesTheQueueButControlsTheNextLookup() throws {
        let invalid = KeyInput(key: GHOSTTY_KEY_X, text: "x", unshifted: 120)
        let fallback = "catch_all=ignore"
        for ignore in [false, true] {
            let extra = ignore ? "\nkeybind=\(fallback)" : ""
            var keys = BindingSequence(try settings("c>d=reset" + extra))
            var bytes: [UInt8] = []
            for event in [a, b, c] {
                let result = try keys.resolve(event, results: event.key == b.key ? [.performed] : [])
                if result.prefix == .extend { bytes += event.text.utf8 }
                if result.prefix == .drop || result.prefix == .flush { bytes.removeAll() }
            }
            #expect(bytes == Array("ac".utf8))
            #expect(keys.isActive)
            let answer = try keys.resolve(invalid)
            #expect(answer == (ignore
                ? BindingResolution(.ignored, prefix: .drop)
                : BindingResolution(.proceed, prefix: .flush)))
            #expect(!keys.isActive)
            #expect(try keys.resolve(c) == BindingResolution(.consumed, prefix: .extend))
        }
    }
}
