import Testing
@testable import YenVT

struct ConfigurationScannerTests {
    private typealias Scanner = ConfigurationScanner
    private let source = "fixture/config.yen"
    private enum Fault: Error { case read }

    private func origin(_ line: Int) -> ConfigurationFile.Origin {
        .init(source: source, line: line)
    }

    private func entry(_ line: Int, _ key: String, _ value: String?) -> Scanner.Token {
        .entry(.init(origin: origin(line), key: key, value: value))
    }

    private func scan(_ bytes: [UInt8], step: Int = 1, fail: Bool = false)
        -> ([Scanner.Token], Scanner.Status) {
        var rest = bytes[...]
        var tokens: [Scanner.Token] = []
        let status = Scanner.scan(source: source, read: { () throws -> ArraySlice<UInt8>? in
            if rest.isEmpty {
                if fail { throw Fault.read }
                return nil
            }
            let chunk = rest.prefix(step)
            rest = rest.dropFirst(chunk.count)
            return chunk
        }, emit: { tokens.append($0) })
        return (tokens, status)
    }

    @Test func malformedBytesRemainDistinctFromReplacementAndBareValues() {
        var bytes: [UInt8] = [255, 32, 61, 32, 34, 128, 34, 10, 35, 192, 10]
        bytes += Array("k=".utf8) + [240, 128, 10, 254, 10]
        bytes += Array("k=\u{fffd}\nlast".utf8)
        let (tokens, status) = scan(bytes)
        #expect(tokens == [
            .malformed(origin: origin(1), key: [255], value: [128]),
            .malformed(origin: origin(3), key: [107], value: [240, 128]),
            .malformed(origin: origin(4), key: [254], value: nil),
            entry(5, "k", "\u{fffd}"), entry(6, "last", nil)
        ])
        #expect(status == .endOfFile)
    }

    @Test func failuresKeepOnlyCompletedLines() {
        let bytes = Array("k=1\r\n# skip\npartial".utf8)
        let (tokens, status) = scan(bytes, step: 4, fail: true)
        #expect(tokens == [entry(1, "k", "1")])
        #expect(status == .readFailure(origin(3)))
        #expect(scan([], fail: true).1 == .readFailure(origin(1)))
        #expect(scan(bytes).0.last == entry(3, "partial", nil))
    }

    @Test func repeatsAndSplitBOMMatchTheTextDecoder() {
        let text = "\u{feff}\u{feff}k=1\r\nconfig-file=?one\r\nkeybind=x=unbind\n"
            + "config-file=?one\nkeybind=x=new_tab\nk=\" é \"\r\nk=\nk"
        let expected = [
            entry(1, "\u{feff}k", "1"), entry(2, "config-file", "?one"), entry(3, "keybind", "x=unbind"),
            entry(4, "config-file", "?one"), entry(5, "keybind", "x=new_tab"),
            entry(6, "k", " é "), entry(7, "k", ""), entry(8, "k", nil)
        ]
        for step in [1, 2, 3, 2048] {
            let (tokens, status) = scan(Array(text.utf8), step: step)
            #expect(tokens == expected)
            #expect(status == .endOfFile)
        }
        let file = ConfigurationFile(text, source: source)
        #expect(file.entries.map(Scanner.Token.entry) == expected)
    }

    @Test func splitBOMAndMultibyteLimitAtExactEOF() {
        let bom: [UInt8] = [0xef, 0xbb, 0xbf]
        let value = String(repeating: "x", count: 4090) + "é"
        let exact = Array(("k=" + value).utf8)
        let over = Array(("k=x" + value).utf8)
        #expect(exact.count == 4094)
        #expect(over.count == 4095)
        for step in [1, 2, 2048] {
            let (accepted, end) = scan(bom + exact, step: step)
            #expect(accepted == [entry(1, "k", value)])
            #expect(end == .endOfFile)

            let (rejected, overflow) = scan(bom + over, step: step)
            #expect(rejected.isEmpty)
            #expect(overflow == .lineTooLong(origin(1)))
        }
    }

    @Test func multibyteLimitCountsCRButNotLF() {
        let value = String(repeating: "é", count: 2046)
        let line = "k=" + value
        #expect(line.utf8.count == 4094)
        let bytes = Array((line + "\n" + line + "\r\nignored=1").utf8)
        let (tokens, status) = scan(bytes, step: 3)
        #expect(tokens == [entry(1, "k", value)])
        #expect(status == .lineTooLong(origin(2)))
    }

    @Test func byteLimitPrecedesCRTrimmingAndFurtherReads() {
        let exact = "k=" + String(repeating: "x", count: 4091)
        let bytes = Array((exact + "\r\n" + exact + "x\r").utf8)
        let (tokens, status) = scan(bytes, step: 2048, fail: true)
        #expect(tokens == [entry(1, "k", String(repeating: "x", count: 4091))])
        #expect(status == .lineTooLong(origin(2)))
    }

    @Test func typedDiagnosticsBeforeOverflowStayInOrder() {
        let text = "macos-option-as-alt=left\nfont-feature\nmacos-option-as-alt=bad\n"
            + String(repeating: " ", count: 4095) + "\nmacos-option-as-alt=false"
        let file = ConfigurationFile(text, source: source)
        #expect(file.diagnostics.map(\.issue) == [
            .fontFeatureValueRequired, .optionAsAlt(.invalidValue("bad")), .lineTooLong
        ])
        #expect(file.diagnostics.map(\.origin) == [origin(2), origin(3), origin(4)])
        #expect(file.optionAsAlt.resolved(layoutID: nil) == .left)
    }
}
