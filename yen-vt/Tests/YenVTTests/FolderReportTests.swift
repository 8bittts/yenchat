import Darwin
import Testing
@testable import YenVT

private let esc = "\u{1b}"

/// The working folder a program reports, as src/termio/stream_handler.zig reportPwd reads it.
struct FolderReportTests {
    private func events(_ output: String) throws -> [PaneEvent] {
        let recorder = EventRecorder()
        let pane = try Fixture.pane(Fixture.command("exec /bin/sleep 20"), recorder: recorder)
        defer { pane.close(grace: 0) }
        pane.writeOutput(output)
        return recorder.events
    }

    private func folders(_ value: String) throws -> [String] {
        try events("\(esc)]7;\(value)\u{07}").compactMap { if case .workingDirectory(let path) = $0 { path } else { nil } }
    }

    @Test(arguments: [("file://localhost/a%20b/%C3%A9", "/a b/\u{e9}"),
                      ("file://localhost/tmp?q#f", "/tmp"),
                      ("kitty-shell-cwd://localhost/a%20b?c#d", "/a%20b?c#d"),
                      ("", "")])
    func aLocalFolderArrivesAsAPath(value: String, path: String) throws {
        #expect(try folders(value) == [path])
    }

    @Test func thisMacsNameIsLocal() throws {
        var name = [CChar](repeating: 0, count: 256)
        try #require(gethostname(&name, name.count - 1) == 0)
        let host = String(decoding: name.prefix { $0 != 0 }.map { UInt8(bitPattern: $0) }, as: UTF8.self)
        #expect(try folders("file://\(host)/tmp") == ["/tmp"])
        #expect(try folders("kitty-shell-cwd://\(host)/tmp") == ["/tmp"])
    }

    // A shell on another computer reports its own folders through ssh.
    @Test(arguments: ["file://other.example/tmp", "http://localhost/tmp", "file:/tmp", "/tmp"])
    func otherReportsAreIgnored(value: String) throws {
        #expect(try events("\(esc)]7;\(value)\u{07}") == [])
    }

    // windowTitle and reportPwd: the folder is the title until a program sets one,
    // and an empty title goes back to the folder.
    @Test func theFolderIsTheTitleUntilAProgramSetsOne() throws {
        let folder = "\(esc)]7;file://localhost/tmp\u{07}"
        #expect(try events(folder) == [.workingDirectory("/tmp"), .title("/tmp")])
        #expect(try events("\(esc)]2;one\u{07}\(folder)\(esc)]2;\u{07}\(esc)]7;\u{07}")
            == [.title("one"), .workingDirectory("/tmp"), .title("/tmp"), .title(""), .workingDirectory("")])
    }

    // The engine keeps a title of at most 255 bytes.
    @Test(arguments: [(255, true), (256, false)])
    func anOverlongTitleIsIgnored(count: Int, kept: Bool) throws {
        let title = String(repeating: "t", count: count)
        #expect(try events("\(esc)]2;\(title)\u{07}") == (kept ? [.title(title)] : []))
    }
}
