import Foundation
import Testing
@testable import YenVT

private let plain = Data("text/plain".utf8).base64EncodedString()
private let both = Data(". text/plain image/png text/html".utf8).base64EncodedString()
private let write = #"\033]5522;type=write:id=w1\033\\\033]5522;type=wdata:mime="# + plain
    + #";eWVu\033\\\033]5522;type=wdata\033\\"#

/// Requests of programs through OSC 52 and OSC 5522. The answers follow src/Surface.zig clipboardWrite,
/// startClipboardRequest, completeClipboardRequest and denyClipboardRequest.
@MainActor
struct HostClipboardTests {
    private func asking(_ query: String, clipboard: [ClipboardContent] = [],
                        _ change: (inout HostSettings.Resolved) -> Void = { _ in }) throws -> HostFixture {
        let host = try HostFixture.asking(query, change)
        host.recorder.clipboard = clipboard
        host.pane.start()
        return host
    }

    private func shows(_ text: String, _ host: HostFixture) async -> Bool {
        await host.until { host.pane.text(visibleOnly: true).contains(text) }
    }

    /// The reply to a later query proves that nothing came before it.
    private func onlyAnswer(_ host: HostFixture) async -> Bool {
        guard await shows("^[[0n", host) else { return false }
        let text = host.pane.text(visibleOnly: true)
        return !text.contains("52;") && host.recorder.questions.isEmpty
    }

    private let yen = ClipboardContent(mime: "text/plain", data: Array("yen".utf8))
    private let image = ClipboardContent(mime: "image/png", data: [0, 1, 254, 255])

    // Phase 7 stops if a question holds the window or the terminal.
    @Test func aQuestionHoldsNeitherTheWindowNorTheTerminal() async throws {
        let host = try asking(#"\033]52;c;?\033\\"#, clipboard: [yen])
        defer { host.pane.close() }
        #expect(await host.until { host.recorder.questions.count == 1 })
        let question = try #require(host.recorder.questions.first)
        #expect(question.kind == .clipboardRead && question.text == "yen")
        try #require(host.pane.pane).core.write(Array("STILL HERE".utf8))
        #expect(await shows("STILL HERE", host))
        #expect(!host.pane.text(visibleOnly: true).contains("]52"))
        question.answer(allow: true)
        #expect(await shows(#"^[]52;c;eWVu^[\"#, host))
    }

    @Test(arguments: [(#"\033]52;c;?\033\\"#, #"^[]52;c;^[\"#),
                      (#"\033]5522;type=read:id=a1;"# + plain + #"\033\\"#, #"^[]5522;type=read:status=EPERM:id=a1^[\"#)])
    func aRefusedReadAnswersWithoutContents(_ query: String, _ reply: String) async throws {
        let host = try asking(query, clipboard: [yen])
        defer { host.pane.close() }
        #expect(await host.until { host.recorder.questions.count == 1 })
        host.recorder.questions.first?.answer(allow: false)
        #expect(await shows(reply, host))
        #expect(!host.pane.text(visibleOnly: true).contains("eWVu"))
    }

    @Test func anAllowedReadServesTypesAndTheirList() async throws {
        let host = try asking(#"\033]5522;type=read:id=a1;"# + both + #"\007"#, clipboard: [yen, image]) {
            $0.values.clipboardRead = .allow
        }
        defer { host.pane.close() }
        func packet(_ rest: String) -> String { "^[]5522;type=read:status=\(rest)^G" }
        let png = Data("image/png".utf8).base64EncodedString()
        let list = Data("text/plain image/png\n".utf8).base64EncodedString()
        let served = packet("OK:id=a1") + packet("DATA:id=a1:mime=Lg==;\(list)")
            + packet("DATA:id=a1:mime=\(plain);eWVu") + packet("DATA:id=a1:mime=\(png);AAH+/w==") + packet("DONE:id=a1")
        #expect(await shows(served, host))
        #expect(host.recorder.questions.isEmpty)
    }

    // Every text name asks for the one text representation (src/terminal/clipboard.zig isTextMime).
    @Test func aTextAliasReadsPlainText() async throws {
        let alias = Data("UTF8_STRING".utf8).base64EncodedString()
        let host = try asking(#"\033]5522;type=read;"# + alias + #"\033\\"#, clipboard: [yen]) { $0.values.clipboardRead = .allow }
        defer { host.pane.close() }
        #expect(await shows("status=DATA:mime=\(alias);eWVu", host))
    }

    // Ghostty.App.swift readClipboard: one representation is loaded once, however often a program names it.
    @Test func aRepeatedTypeIsReadOnce() async throws {
        let names = Data("image/png UTF8_STRING image/png TEXT".utf8).base64EncodedString()
        let host = try asking(#"\033]5522;type=read;"# + names + #"\033\\"#, clipboard: [yen, image]) { $0.values.clipboardRead = .allow }
        defer { host.pane.close() }
        #expect(await shows("type=read:status=DONE", host))
        #expect(host.recorder.mimesRead == [["image/png", "text/plain"]])
    }

    // A list of types tells no contents, and an empty clipboard has none, so neither asks.
    @Test(arguments: [("Lg==", "DATA:mime=Lg==;" + Data("text/plain\n".utf8).base64EncodedString()), (plain, #"OK^[\^[]5522;type=read:status=DONE"#)])
    func aReadThatDisclosesNothingDoesNotAsk(_ types: String, _ reply: String) async throws {
        let host = try asking(#"\033]5522;type=read;"# + types + #"\033\\"#, clipboard: types == "Lg==" ? [yen] : [])
        defer { host.pane.close() }
        #expect(await shows("type=read:status=DONE", host))
        #expect(host.pane.text(visibleOnly: true).contains(reply))
        #expect(host.recorder.questions.isEmpty)
    }

    @Test func aDeniedOrEmptyReadIsSilent() async throws {
        for access in [ConfigurationValues.ClipboardAccess.deny, .ask] {
            let host = try asking(#"\033]52;c;?\033\\\033[5n"#, clipboard: access == .deny ? [yen] : []) {
                $0.values.clipboardRead = access
            }
            defer { host.pane.close() }
            #expect(await onlyAnswer(host))
        }
    }

    // macOS has no primary clipboard. OSC 52 always reads the standard one.
    @Test func thePrimaryClipboardIsUnsupported() async throws {
        let host = try asking(#"\033]5522;type=read:loc=primary;"# + plain + #"\033\\\033]52;p;?\033\\"#, clipboard: [yen]) {
            $0.values.clipboardRead = .allow
        }
        defer { host.pane.close() }
        #expect(await shows(#"^[]5522;type=read:status=ENOSYS^[\^[]52;p;eWVu^[\"#, host))
    }

    // MARK: Writes

    @Test(arguments: [(#"\033]52;c;eWVu\007"#, HostClipboard.standard, ""), (#"\033]52;s;eWVu\007"#, .selection, ""),
                      (write, .standard, #"^[]5522;type=write:status=DONE:id=w1^[\"#)])
    func anAllowedWriteReachesTheClipboard(_ query: String, _ place: HostClipboard, _ reply: String) async throws {
        let host = try asking(query + #"\033[5n"#)
        defer { host.pane.close() }
        #expect(await host.until { host.recorder.actions == [.copy([yen], place)] })
        #expect(await shows("^[[0n", host))
        if reply.isEmpty {
            #expect(!host.pane.text(visibleOnly: true).contains("52;"))
        } else {
            #expect(await shows(reply, host))
        }
        #expect(host.recorder.questions.isEmpty)
    }

    @Test func anEmptyWriteClearsTheClipboard() async throws {
        let host = try asking(#"\033]52;c;\007"#)
        defer { host.pane.close() }
        #expect(await host.until { host.recorder.actions == [.copy([.init(mime: "text/plain", data: [])], .standard)] })
    }

    @Test(arguments: [true, false])
    func aWriteWaitsForThePerson(allow: Bool) async throws {
        let host = try asking(write) { $0.values.clipboardWrite = .ask }
        defer { host.pane.close() }
        #expect(await host.until { host.recorder.questions.count == 1 })
        let question = try #require(host.recorder.questions.first)
        #expect(question.kind == .clipboardWrite && question.text == "yen")
        #expect(host.recorder.actions.isEmpty)
        question.answer(allow: allow)
        #expect(await shows("type=write:status=\(allow ? "DONE" : "EPERM"):id=w1", host))
        #expect(host.recorder.actions == (allow ? [.copy([yen], .standard)] : []))
    }

    @Test func aDeniedWriteChangesNothing() async throws {
        let host = try asking(#"\033]52;c;eWVu\007"# + write) { $0.values.clipboardWrite = .deny }
        defer { host.pane.close() }
        #expect(await shows("type=write:status=EPERM:id=w1", host))
        #expect(host.recorder.actions.isEmpty && host.recorder.questions.isEmpty)
    }

    @Test func aFailedWriteIsNotReportedAsDone() async throws {
        let host = try asking(write)
        defer { host.pane.close() }
        host.recorder.performs = false
        #expect(await shows("type=write:status=EIO:id=w1", host))
    }

    // src/termio/stream_handler.zig deviceAttributes: a program that sees no feature 52 never asks.
    @Test(arguments: [(ConfigurationValues.ClipboardAccess.allow, ";52"), (.ask, ";52"), (.deny, "")])
    func deviceAttributesReportWriteAccess(_ access: ConfigurationValues.ClipboardAccess, _ feature: String) async throws {
        let host = try asking(#"\033[c"#) { $0.values.clipboardWrite = access }
        defer { host.pane.close() }
        #expect(await shows("^[[?62;22\(feature)c", host))
    }

    // MARK: Remembered decisions

    private func request(_ kind: String, _ password: String, _ text: String = "yen") -> [UInt8] {
        func base64(_ text: String) -> String { Data(text.utf8).base64EncodedString() }
        let head = "\u{1b}]5522;type=\(kind):pw=\(base64(password)):name=\(base64("editor"))"
        guard kind == "write" else { return Array("\(head);\(plain)\u{1b}\\".utf8) }
        return Array("\(head)\u{7}\u{1b}]5522;type=wdata:mime=\(plain);\(base64(text))\u{7}\u{1b}]5522;type=wdata\u{7}".utf8)
    }

    /// How many questions stand after a request and the answer to a later query.
    private func questions(_ host: HostFixture, after output: [UInt8]) async throws -> Int {
        let core = try #require(host.pane.pane).core
        core.write(Array("\u{1b}[2J\u{1b}[H".utf8) + output + Array("\u{1b}[5n".utf8))
        try #require(await shows("^[[0n", host))
        // Requests and their answers pass the main queue.
        try await Task.sleep(for: .milliseconds(50))
        return host.recorder.questions.count
    }

    // src/Surface.zig completeClipboardRequest and src/terminal/kitty/clipboard_grants.zig: a grant belongs to
    // one password and one direction, and a full reset drops it.
    @Test(arguments: ["read", "write"])
    func aRememberedYesCoversLaterRequestsWithThePassword(_ kind: String) async throws {
        let host = try asking("READY", clipboard: [yen]) { $0.values.clipboardWrite = .ask }
        defer { host.pane.close() }
        #expect(await shows("READY", host))
        #expect(try await questions(host, after: request(kind, "one")) == 1)
        let question = try #require(host.recorder.questions.first)
        #expect(question.canRemember && question.contents == [yen])
        question.answer(allow: true)
        #expect(await shows("status=DONE", host))
        #expect(try await questions(host, after: request(kind, "one")) == 2)
        host.recorder.questions.last?.answer(allow: true, remember: true)
        #expect(try await questions(host, after: request(kind, "one")) == 2)
        #expect(await shows("status=DONE", host))
        #expect(try await questions(host, after: request(kind, "two")) == 3)
        #expect(try await questions(host, after: request(kind == "read" ? "write" : "read", "one")) == 4)
        #expect(try await questions(host, after: Array("\u{1b}c".utf8) + request(kind, "one")) == 5)
    }

    // The bytes arrive in any pieces, and controls inside a sequence do not count.
    @Test func thePasswordIsFoundInSplitOutput() async throws {
        let host = try asking("READY", clipboard: [yen])
        defer { host.pane.close() }
        #expect(await shows("READY", host))
        _ = try await questions(host, after: request("read", "one"))
        host.recorder.questions.last?.answer(allow: true, remember: true)
        let core = try #require(host.pane.pane).core
        for byte in request("read", "one") { core.write([byte, 0]) }
        #expect(try await questions(host, after: []) == 1)
    }

    /// A pane whose person said yes, for the session, to the password "one".
    private func remembering(_ kind: String) async throws -> HostFixture {
        let host = try asking("READY", clipboard: [yen]) { $0.values.clipboardWrite = .ask }
        try #require(await shows("READY", host))
        try #require(try await questions(host, after: request(kind, "one")) == 1)
        host.recorder.questions.last?.answer(allow: true, remember: true)
        try #require(try await questions(host, after: request(kind, "one")) == 1)
        return host
    }

    /// The first packet of a write, which stays open.
    private func begun(_ password: String) -> [UInt8] { request("write", password).prefix { $0 != 7 } + [7] }

    /// The same output with 8-bit introducers, which the parser takes inside an escape sequence.
    private func c1(_ output: [UInt8]) -> [UInt8] {
        output.split(separator: 0x1b, omittingEmptySubsequences: true).flatMap { part in
            part.first == UInt8(ascii: "]") ? [0x1b, UInt8(ascii: "["), 0x9d] + part.dropFirst() : [0x1b] + part
        }
    }

    // The library starts a sequence at a C1 byte too, and it can stand in the same output as a request with a yes.
    @Test(arguments: ["read", "write"], [true, false])
    func aC1RequestTakesNoOtherPassword(_ kind: String, first: Bool) async throws {
        let host = try await remembering(kind)
        defer { host.pane.close() }
        let hidden = c1(request(kind, "two")), known = request(kind, "one")
        #expect(try await questions(host, after: first ? hidden + known : known + hidden) == 2)
    }

    @Test func aC1WriteTakesNoPasswordOfAnOpenWrite() async throws {
        let host = try await remembering("write")
        defer { host.pane.close() }
        #expect(try await questions(host, after: begun("one") + c1(request("write", "two"))) == 2)
        #expect(try await questions(host, after: c1(request("write", "two")) + begun("one")) == 3)
    }

    // The library drops a head with a bad field (src/terminal/kitty/clipboard_command.zig Metadata.parse) and a sequence
    // over 8 MiB (src/terminal/osc.zig MAX_ALLOCATING_BUF), and keeps the write that was open.
    @Test(arguments: ["long", "field", "base64", "name", "payload"])
    func aWriteAsksWhenItsPasswordIsUncertain(_ flaw: String) async throws {
        let host = try await remembering("write")
        defer { host.pane.close() }
        let long = "x=" + String(repeating: "y", count: 5000) + ":"
        func flawed(_ output: [UInt8], _ field: String) -> [UInt8] {
            let start = Array("\u{1b}]5522;".utf8)
            return start + field.utf8 + output.dropFirst(start.count)
        }
        let output: [UInt8] = switch flaw {
        case "long": begun("one") + flawed(request("write", "two"), long)
        case "field": begun("two") + flawed(begun("one"), "x:")
        case "base64": begun("two") + flawed(begun("one"), "mime=!:")
        case "name": begun("two") + begun("one").dropLast() + Array(":name=\(String(repeating: "eXl5", count: 100))\u{7}".utf8)
        default: begun("two") + begun("one").dropLast() + Array(";\(String(repeating: "y", count: 9 << 20))\u{7}".utf8)
        }
        let data = request("write", "two").drop { $0 != 7 }.dropFirst()
        #expect(try await questions(host, after: flaw == "long" ? output : output + data) == 2)
    }

    // CAN and SUB cancel a request, so the password in it counts for nothing.
    @Test(arguments: [0x18, 0x1a] as [UInt8])
    func aCanceledWriteLendsNoPassword(_ cancel: UInt8) async throws {
        let host = try await remembering("write")
        defer { host.pane.close() }
        let data = request("write", "two").drop { $0 != 7 }.dropFirst()
        #expect(try await questions(host, after: begun("two") + begun("one").dropLast() + [cancel] + data) == 2)
    }

    @Test func aRequestWithoutAPasswordCannotBeRemembered() async throws {
        let host = try asking(#"\033]52;c;?\033\\"#, clipboard: [image, yen])
        defer { host.pane.close() }
        #expect(await host.until { host.recorder.questions.count == 1 })
        #expect(host.recorder.questions.first?.canRemember == false)
    }
}
