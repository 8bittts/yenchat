// Replies and effects reach the pty: a hex-echo child sends a query and
// prints every byte that comes back, so each check reads the bytes the child
// received, not the bytes the pane meant to send.
import Foundation
import Testing
@testable import YenVT

private let esc = "\u{1b}"

/// Send `query` from a child and return the hex of what reached it, once
/// `until` appears or the deadline passes.
private func replies(_ query: String, until expected: String, identity: Identity = Fixture.identity,
                     clipboard: PaneClipboard = DenyingClipboard(),
                     configure: (Pane) throws -> Void = { _ in }) throws -> (String, Pane) {
    let pane = try readyHexPane(query, identity: identity, clipboard: clipboard)
    try configure(pane)
    waitUntil { (try? pane.hexScreen().contains(expected)) ?? false }
    return (try pane.hexScreen(), pane)
}

@Suite("Identity answers equal the Phase 1 identity rows")
struct IdentityTests {
    // EID-da1: CSI ? 62 ; 22 ; 52 c while clipboard writes are allowed.
    @Test func primaryDeviceAttributesWithClipboard() throws {
        let want = hex("\(esc)[?62;22;52c")
        let (got, pane) = try replies("\\e[c", until: want, clipboard: FakeClipboard(allowsWrite: true))
        defer { pane.close() }
        #expect(got == want)
    }

    // The reference drops 52 when clipboard writes are denied.
    @Test func primaryDeviceAttributesWithoutClipboard() throws {
        let want = hex("\(esc)[?62;22c")
        let (got, pane) = try replies("\\e[c", until: want)
        defer { pane.close() }
        #expect(got == want)
    }

    // EID-da2: CSI > 1 ; 10 ; 0 c.
    @Test func secondaryDeviceAttributes() throws {
        let want = hex("\(esc)[>1;10;0c")
        let (got, pane) = try replies("\\e[>c", until: want)
        defer { pane.close() }
        #expect(got == want)
    }

    // EID-xtversion: DCS > | yen 1.0.<build> ST.
    @Test func xtversion() throws {
        let want = hex("\(esc)P>|yen 1.0.313\(esc)\\")
        let (got, pane) = try replies("\\e[>q", until: want)
        defer { pane.close() }
        #expect(got == want)
    }

    // DA3: the reference does not answer (it logs "unimplemented"); the
    // library always answers. This records the difference, so a change in
    // either shows up here (EFD-device-attributes).
    @Test func tertiaryDeviceAttributesDifferFromReference() throws {
        let want = hex("\(esc)P!|00000000\(esc)\\")
        let (got, pane) = try replies("\\e[=c", until: want)
        defer { pane.close() }
        #expect(got == want)
    }

    // EID-term, EID-term-program, EID-colorterm reach the child.
    @Test func childEnvironmentIdentity() throws {
        let pane = try Fixture.pane(Fixture.command(#"print -r -- "T=$TERM P=$TERM_PROGRAM C=$COLORTERM"; sleep 5"#))
        defer { pane.close() }
        waitUntil { (try? pane.screenText().contains("T=")) ?? false }
        #expect(try pane.screenText().contains("T=xterm-yen P=yen C=truecolor"))
    }

    @Test func configuredTermMatchesTheChildAndCapabilityReply() throws {
        var identity = Fixture.identity
        identity.terminfoName = "xterm-256color"
        let pane = try Fixture.pane(Fixture.command(#"print -r -- "$TERM""#), identity: identity)
        defer { pane.close() }
        #expect(pane.waitForOutputEnd(timeout: 10))
        let term = try pane.screenText().trimmingCharacters(in: .whitespacesAndNewlines)
        #expect(term == "xterm-256color")

        let (got, query) = try replies("\\eP+q544e\\e\\\\", until: hex("\(esc)\\"), identity: identity)
        defer { query.close() }
        let encoded = hex("xterm-256color").uppercased()
        #expect(got == hex("\(esc)P1+r544E=\(encoded)\(esc)\\"))
    }

    @Test func invalidTerminalNameCannotStartAChild() throws {
        for name in ["", "xterm\u{0}-256color"] {
            var identity = Fixture.identity
            identity.terminfoName = name
            #expect(throws: VTError.self) {
                let pane = try Fixture.pane(Fixture.command("print started"), identity: identity)
                pane.close()
            }
        }
    }

    // Negative control: the library's own answers differ from the rows, so
    // a pane that skipped the identity callbacks fails the checks above.
    @Test func negativeControlLibraryDefaultsDiffer() throws {
        let da1 = hex("\(esc)[?62;22;52c")
        let (got1, p1) = try replies("\\e[c", until: "63", identity: .libraryDefaults,
                                     clipboard: FakeClipboard(allowsWrite: true))
        defer { p1.close() }
        #expect(!got1.isEmpty)
        #expect(got1 != da1)
        let da2 = hex("\(esc)[>1;10;0c")
        let (got2, p2) = try replies("\\e[>c", until: "63", identity: .libraryDefaults)
        defer { p2.close() }
        #expect(!got2.isEmpty)
        #expect(got2 != da2)
        let xt = hex("\(esc)P>|yen 1.0.313\(esc)\\")
        let (got3, p3) = try replies("\\e[>q", until: hex("\(esc)\\"), identity: .libraryDefaults)
        defer { p3.close() }
        #expect(got3.contains(hex("libghostty")))
        #expect(got3 != xt)
    }
}

@Suite("Effects: each callback's answer reaches the pty, each off decision stays silent")
struct EffectReplyTests {
    // Size report CSI 18 t: the size callback answers with the grid size.
    @Test func sizeReport() throws {
        let want = hex("\(esc)[8;24;80t")
        let (got, pane) = try replies("\\e[18t", until: want)
        defer { pane.close() }
        #expect(got == want)
    }

    // Color scheme report CSI ? 996 n: dark is 1.
    @Test func colorSchemeReport() throws {
        let want = hex("\(esc)[?997;1n")
        let (got, pane) = try replies("\\e[?996n", until: want)
        defer { pane.close() }
        #expect(got == want)
    }

    // ENQ: the reference's default enquiry response is empty, so nothing
    // comes back before the DA1 sentinel.
    @Test func enquiryAnswersEmpty() throws {
        let sentinel = hex("\(esc)[?62;22c")
        let (got, pane) = try replies("\\x05\\e[c", until: sentinel)
        defer { pane.close() }
        #expect(got == sentinel)
        #expect(pane.effectCounts()["enquiry"] == 1)
    }

    // OSC 7501 ; ? : program status is off, as in the reference, so no reply
    // precedes the sentinel.
    @Test func programStatusIsSilent() throws {
        let sentinel = hex("\(esc)[?62;22c")
        let (got, pane) = try replies("\\e]7501;?\\e\\\\\\e[c", until: sentinel)
        defer { pane.close() }
        #expect(got == sentinel)
        #expect(pane.effectCounts()["program_status"] == nil)
    }

    // OSC 52 read: the injected clipboard answers, and the base64 reply
    // reaches the child.
    @Test func clipboardReadReachesPty() throws {
        let fake = FakeClipboard(allowsWrite: true, initial: "yen")
        let want = hex("\(esc)]52;c;eWVu")
        let (got, pane) = try replies("\\e]52;c;?\\e\\\\", until: want, clipboard: fake)
        defer { pane.close() }
        #expect(got.hasPrefix(want))
        #expect(fake.reads == 1)
    }

    // OSC 52 read denied: the library answers with an empty payload, so no
    // clipboard text reaches the child.
    @Test func clipboardReadDenied() throws {
        let sentinel = hex("\(esc)[?62;22c")
        let (got, pane) = try replies("\\e]52;c;?\\e\\\\\\e[c", until: sentinel)
        defer { pane.close() }
        #expect(got == hex("\(esc)]52;c;\(esc)\\") + sentinel)
    }
}

@Suite("Effects: notifications reach the host")
struct EffectEventTests {
    @Test func eventsArrive() throws {
        let recorder = EventRecorder()
        let fake = FakeClipboard(allowsWrite: true)
        let pane = try Fixture.pane(Fixture.command("sleep 10"), clipboard: fake, recorder: recorder)
        defer { pane.close() }
        pane.writeOutput("\u{07}")
        pane.writeOutput("\(esc)]2;pane title\u{07}")
        pane.writeOutput("\(esc)]7;file://localhost/private/tmp\u{07}")
        pane.writeOutput("\(esc)]9;done\u{07}")
        pane.writeOutput("\(esc)]9;4;1;40\u{07}")
        pane.writeOutput("\(esc)]133;A\u{07}")
        pane.writeOutput("\(esc)]133;D;3\u{07}")
        pane.writeOutput("\(esc)]133;D\u{07}")
        pane.writeOutput("\(esc)]52;c;eWVu\u{07}")
        pane.writeOutput("\(esc)]9999;x\u{07}")
        pane.writeOutput("\(esc)[8;30;100t")
        pane.writeOutput("\(esc)c")
        let events = recorder.events
        #expect(events.contains(.bell))
        #expect(events.contains(.title("pane title")))
        #expect(events.contains(.workingDirectory("/private/tmp")))
        #expect(events.contains(.notification(title: "", body: "done")))
        #expect(events.contains(.progress(state: 1, percent: 40)))
        let codes = events.compactMap { if case .semanticPrompt(_, let code) = $0 { .some(code) } else { nil } } as [Int32?]
        #expect(codes == [nil, 3, nil])
        #expect(events.contains(.clipboardWritten(location: 0, mimes: ["text/plain"])))
        #expect(fake.text == "yen")
        #expect(events.contains { if case .unknownSequence = $0 { true } else { false } })
        #expect(events.contains(.resizeWindowRequest(columns: 100, rows: 30)))
        #expect(events.contains(.reset))
    }

    // A clipboard that denies writes keeps its contents.
    @Test func clipboardWriteDenied() throws {
        let fake = FakeClipboard(allowsWrite: false, initial: "keep")
        let pane = try Fixture.pane(Fixture.command("sleep 10"), clipboard: fake)
        defer { pane.close() }
        pane.writeOutput("\(esc)]52;c;eWVu\u{07}")
        #expect(fake.writes == 1)
        #expect(fake.text == "keep")
    }
}
