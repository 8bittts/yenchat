import CoreGraphics
import Foundation
import GhosttyVt
import Testing
@testable import YenVT

/// Attacks on the two recordings of the inspector. Each program prints what it reads, because a terminal shows
/// typed text only when the program or the terminal's echo prints it.
@MainActor
struct InspectorPrivacyTests {
    private final class Secure { var isOn = false }

    private func recording(_ script: String, secure: Secure = Secure()) async throws -> HostFixture {
        let host = try HostFixture(script)
        host.pane.start()
        try #require(await shows("READY", host))
        host.pane.recordKeys(true) { secure.isOn }
        host.pane.recordOutput(true, text: true) { secure.isOn }
        return host
    }

    private func shows(_ text: String, _ host: HostFixture) async -> Bool {
        await host.until(.seconds(20)) { host.pane.text(visibleOnly: false).contains(text) }
    }

    /// The characters of the kept text rows.
    private func text(_ host: HostFixture) -> String {
        host.pane.recordedOutput.filter { $0.kind == .print }.map { String($0.text.dropFirst().prefix(1)) }.joined()
    }

    /// Output that is not secret after all earlier output, so an empty recording proves something.
    private func resumes(_ host: HostFixture, _ line: String) async -> Bool {
        host.pane.resumeOutput()
        host.pane.send(text: line)
        return await host.until(.seconds(20)) { text(host).contains(line) }
    }

    private func type(_ letters: String, _ host: HostFixture) {
        for letter in letters { _ = host.pane.send(.letter(letter)) }
    }

    private static let enter = HostKey(keyCode: 0x24, action: .press, text: "\r", unshifted: 13)
    private static let echo = "stty raw -echo; printf READY; exec cat -u"

    @Test func outputIsKeptWhileNothingIsSecret() async throws {
        let host = try await recording(Self.echo)
        defer { host.pane.close() }
        type("ab", host)
        #expect(await host.until { text(host) == "ab" })
        #expect(host.pane.outputRecording == .on)
        #expect(host.pane.recordedKeys.map(\.text) == ["a", "b"])
        host.pane.clearRecordedOutput()
        #expect(host.pane.recordedOutput.isEmpty)
        for _ in 0..<150 { type("x", host) }
        #expect(await host.until { host.pane.recordedOutput.last?.number == 152 })
        #expect(host.pane.recordedOutput.count == 100)
    }

    /// The panel can open while the child is still on its way. Without a child nobody knows whether it reads a secret.
    @Test func outputIsKeptFromTheStartOfALateChild() async throws {
        let slow = SlowStart(.spawning)
        let host = try HostFixture(Self.echo)
        defer { slow.finish(); host.pane.close() }
        slow.hold(host)
        host.pane.start()
        try #require(await host.until { slow.isWaiting })
        host.pane.recordKeys(true) { false }
        host.pane.recordOutput(true, text: true) { false }
        #expect(host.pane.keyRecording == .secret && host.pane.outputRecording != .on)
        slow.finish()
        #expect(await shows("READY", host))
        #expect(host.pane.keyRecording == .on)
        host.pane.resumeOutput()
        type("ab", host)
        #expect(await host.until { text(host).hasSuffix("ab") }, "\(text(host)) \(host.pane.outputRecording)")
    }

    /// The program prints the password after it has turned the echo on again.
    @Test func aPasswordThatTheProgramPrintsLaterIsNotKept() async throws {
        let host = try await recording(#"stty -echo; printf READY; read -r x; stty echo; echo "got:$x:DONE"; exec cat -u"#)
        defer { host.pane.close() }
        #expect(host.pane.outputRecording == .secret)
        type("abba", host)
        _ = host.pane.send(Self.enter)
        #expect(await shows("got:abba:DONE", host))
        #expect(host.pane.outputRecording == .stopped)
        #expect(host.pane.recordedOutput.isEmpty && host.pane.recordedKeys.isEmpty)
        #expect(await resumes(host, "later"))
        #expect(!text(host).contains("abba"))
    }

    @Test func aPromptWithoutTypingOnlyPauses() async throws {
        let host = try await recording("stty -echo; printf 'READY hidden'; sleep 1; printf 'inner SHOWN'; sleep 1; stty echo; exec cat -u")
        defer { host.pane.close() }
        #expect(host.pane.outputRecording == .secret)
        #expect(await shows("SHOWN", host))
        #expect(host.pane.recordedOutput.isEmpty)
        #expect(await host.until { host.pane.outputRecording == .on })
        host.pane.send(text: "x")
        #expect(await host.until { text(host) == "x" })
    }

    @Test func aPasteIntoAPasswordPromptIsNotKept() async throws {
        let host = try await recording(#"stty -echo; printf READY; read -r x; stty echo; echo "got:$x:DONE"; exec cat -u"#)
        defer { host.pane.close() }
        host.pane.paste("hunter2")
        #expect(host.pane.outputRecording == .stopped)
        _ = host.pane.send(Self.enter)
        #expect(await shows("got:hunter2:DONE", host))
        #expect(host.pane.recordedOutput.isEmpty && host.pane.recordedKeys.isEmpty)
    }

    /// Text can also come from an input method, an automation or a key binding.
    @Test(arguments: ["send", "action", "sequence", "event"]) func everyWayToTheProgramStopsTheOutput(way: String) async throws {
        let secure = Secure(), host = try await recording(Self.echo, secure: secure)
        defer { host.pane.close() }
        if way == "event" { host.pane.pane?.writeOutput("\u{1b}[?5522h") }
        secure.isOn = true
        switch way {
        case "send": host.pane.send(text: "hunter2")
        case "action": #expect(host.pane.perform(action: "text:hunter2"))
        case "sequence": #expect(host.pane.perform(action: "csi:mhunter2"))
        default: #expect(host.pane.perform(action: "paste_from_clipboard"))
        }
        secure.isOn = false
        #expect(host.pane.outputRecording == .stopped)
        if way != "event" { #expect(await shows("hunter2", host)) }
        #expect(host.pane.recordedOutput.isEmpty)
    }

    /// A program can ask for the clipboard, which can hold a password, and print it later.
    @Test func aClipboardThatIsReadInSecretStopsTheOutput() async throws {
        let secure = Secure(), host = try await recording(Self.echo, secure: secure)
        defer { host.pane.close() }
        host.recorder.clipboard = [ClipboardContent(mime: "text/plain", data: Array("yen".utf8))]
        secure.isOn = true
        host.pane.pane?.writeOutput("\u{1b}]52;c;?\u{1b}\\")
        #expect(await host.until { host.recorder.questions.count == 1 })
        #expect(host.pane.outputRecording == .secret)
        try #require(host.recorder.questions.first).answer(allow: true)
        secure.isOn = false
        #expect(host.pane.outputRecording == .stopped)
        // The program prints the reply, which is itself a request to write the clipboard.
        #expect(await host.until { host.recorder.actions.contains { if case .copy = $0 { true } else { false } } })
        #expect(host.pane.recordedOutput.isEmpty)
    }

    /// Secure input begins between the press and the release of a key, and ends before the program prints.
    @Test func secureInputBetweenPressAndReleaseHidesWhatFollows() async throws {
        let secure = Secure()
        let host = try await recording(#"stty raw -echo; printf READY; x=$(dd bs=1 count=4 2>/dev/null); printf "got:$x:DONE"; exec cat -u"#,
                                       secure: secure)
        defer { host.pane.close() }
        type("a", host)
        secure.isOn = true
        #expect(host.pane.outputRecording == .secret)
        _ = host.pane.send(.letter("a", 0, .release))
        type("bn", host)
        secure.isOn = false
        _ = host.pane.send(.letter("n", 0, .release))
        type("t", host)
        #expect(await shows("got:abnt:DONE", host))
        #expect(host.pane.recordedOutput.isEmpty)
        #expect(host.pane.recordedKeys.map(\.text) == ["a", "t"] && host.pane.recordedKeys.allSatisfy { $0.action == .press })
    }

    /// Output that comes while secure input is on can answer a key of another window of this terminal.
    @Test func outputDuringSecureInputIsNotKept() async throws {
        let secure = Secure()
        let host = try await recording("stty raw -echo; printf READY; sleep 1; printf SHOWN; exec cat -u", secure: secure)
        defer { host.pane.close() }
        secure.isOn = true
        #expect(await shows("SHOWN", host))
        // The answer about secure input comes from the main thread after the text is on the screen.
        try await Task.sleep(for: .milliseconds(100))
        secure.isOn = false
        host.pane.send(text: "x")
        #expect(await host.until { text(host) == "x" })
    }

    @Test func aKeyHeldAcrossThePromptIsNotKeptAfterIt() async throws {
        let secure = Secure(), host = try await recording(Self.echo, secure: secure)
        defer { host.pane.close() }
        type("a", host)
        #expect(await host.until { text(host) == "a" })
        secure.isOn = true
        _ = host.pane.send(.letter("a", 0, .repeatPress))
        secure.isOn = false
        for action in [KeyInput.Action.repeatPress, .repeatPress, .release] { _ = host.pane.send(.letter("a", 0, action)) }
        #expect(await shows("READYaaaa", host))
        #expect(text(host) == "a" && host.pane.recordedKeys.count == 1)
    }

    /// The keys of a composition go to the input method, and its text comes with a later key.
    @Test func aCompositionThatBeganInSecretIsNotKeptWhenItEnds() async throws {
        let secure = Secure(), host = try await recording(Self.echo, secure: secure)
        defer { host.pane.close() }
        secure.isOn = true
        _ = host.pane.send(HostKey(keyCode: 0, action: .press, text: "", unshifted: 0x61, composing: true))
        _ = host.pane.send(HostKey(keyCode: 0, action: .release, unshifted: 0x61))
        secure.isOn = false
        _ = host.pane.send(HostKey(keyCode: 0x24, action: .press, text: "é", unshifted: 13))
        #expect(host.pane.recordedKeys.isEmpty)
        _ = host.pane.send(.letter("b"))
        #expect(host.pane.recordedKeys.map(\.text) == ["b"])
    }

    /// An input method can commit a phrase in parts. The app sends each part as a press of key 0 without a release.
    @Test(arguments: [false, true]) func everyPartOfASecretCompositionIsHidden(firstPartInSecret: Bool) async throws {
        let secure = Secure(), host = try await recording(Self.echo, secure: secure)
        defer { host.pane.close() }
        func commit(_ text: String) { _ = host.pane.send(HostKey(keyCode: 0, action: .press, text: text)) }
        secure.isOn = true
        _ = host.pane.send(HostKey(keyCode: 5, action: .press, unshifted: 0x67, composing: true))
        if firstPartInSecret { commit("한") }
        secure.isOn = false
        _ = host.pane.send(HostKey(keyCode: 5, action: .release, unshifted: 0x67))
        if !firstPartInSecret { commit("한") }
        _ = host.pane.send(HostKey(keyCode: 15, action: .press, unshifted: 0x72, composing: true))
        commit("글")
        #expect(host.pane.recordedKeys.isEmpty)
        _ = host.pane.send(.letter("b"))
        #expect(host.pane.recordedKeys.map(\.text) == ["b"])
    }

    /// The panel can open while the program is in the middle of a sequence.
    @Test func theRestOfASequenceIsNotShownAsText() async throws {
        let host = try HostFixture(#"stty raw -echo; printf 'READY\033]2;title'; dd bs=1 count=1 2>/dev/null; printf 'more\007'; exec cat -u"#)
        defer { host.pane.close() }
        host.pane.start()
        try #require(await shows("READY", host))
        host.pane.recordOutput(true, text: true) { false }
        host.pane.send(text: "1")
        #expect(await host.until { host.recorder.events.contains { if case .title("title1more") = $0 { true } else { false } } })
        host.pane.send(text: "x")
        #expect(await host.until { text(host).hasSuffix("x") })
        #expect(text(host) == "x")
    }

    @Test func aClosedPaneKeepsNothing() async throws {
        let host = try await recording(Self.echo), pane = try #require(host.pane.pane)
        type("ab", host)
        #expect(await host.until { text(host) == "ab" })
        host.pane.close()
        #expect(host.pane.recordedOutput.isEmpty && host.pane.recordedKeys.isEmpty)
        host.pane.recordOutput(true, text: true) { false }
        #expect(!pane.output.isOn)
        #expect(await host.until { !host.closed.isEmpty })
        #expect(pane.output.events.isEmpty)
    }

    @Test func aClosedPanelKeepsNothingAndDoesNotForgetTheStop() async throws {
        let secure = Secure(), host = try await recording(Self.echo, secure: secure)
        defer { host.pane.close() }
        type("a", host)
        #expect(await host.until { text(host) == "a" })
        secure.isOn = true
        type("b", host)
        host.pane.recordOutput(false)
        #expect(host.pane.recordedOutput.isEmpty)
        secure.isOn = false
        host.pane.recordOutput(true, text: true) { false }
        #expect(host.pane.outputRecording == .stopped)
    }

    /// The program neither reads nor ends its prompt, and it leaves a sequence open.
    @Test func aProgramThatNeverAnswersKeepsTheRecordingOff() async throws {
        let host = try await recording(#"stty -echo; printf 'READY\033]2;open'; exec sleep 60"#)
        defer { host.pane.close() }
        for _ in 0..<40 { type("ab", host) }
        host.pane.paste("hunter2")
        #expect(!host.pane.canResumeOutput)
        host.pane.resumeOutput()
        #expect(host.pane.outputRecording == .stopped, "A prompt that is still open is no time to go on")
        #expect(await host.pane.inspectTerminal() != nil)
        #expect(host.pane.recordedOutput.isEmpty && host.pane.recordedKeys.isEmpty)
    }

    @Test func theReasonAfterTheProgramIsItsEnd() async throws {
        let host = try await recording("stty raw -echo; printf READY; head -c 1")
        defer { host.pane.close() }
        #expect(host.pane.outputRecording == .on && host.pane.keyRecording == .on && host.pane.canResumeOutput)
        host.pane.send(text: "x")
        #expect(await host.until(.seconds(20)) { host.pane.processExited })
        #expect(host.pane.outputRecording == .ended && host.pane.keyRecording == .ended && !host.pane.canResumeOutput)
    }

    @Test func aCoveredPanelKeepsNoOutput() async throws {
        let host = try await recording(Self.echo)
        defer { host.pane.close() }
        host.pane.coverOutput(true)
        type("a", host)
        #expect(await shows("READYa", host))
        host.pane.coverOutput(false)
        type("b", host)
        #expect(await host.until { text(host) == "b" })
    }

    @Test func thePersonCanPauseTheOutput() async throws {
        let host = try await recording(Self.echo)
        defer { host.pane.close() }
        host.pane.pauseOutput()
        #expect(host.pane.outputRecording == .paused)
        type("a", host)
        #expect(await shows("READYa", host))
        #expect(host.pane.recordedOutput.isEmpty)
        host.pane.resumeOutput()
        type("b", host)
        #expect(await host.until { text(host) == "b" })
    }
}
