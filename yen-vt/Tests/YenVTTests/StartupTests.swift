// What the terminal holds from its first byte: the modes and colors the
// reference sets when it creates a terminal (src/termio/Termio.zig), read
// back by a hex-echo child, so each check reads the bytes that reached the
// pty. The expected replies are the 1.313 app's own answers
// (rebuild/guest/probes/ar-replies-off.json) for YEN's default theme.
import Foundation
import Testing
@testable import YenVT

private let esc = "\u{1b}"
/// DA1 without the clipboard feature: a reply every pane gives, sent after
/// the query under test, so its arrival means everything before it arrived.
private let sentinelQuery = "\\e[c"
private let sentinel = hex("\(esc)[?62;22c")

/// Send `query` and then the sentinel, and return what reached the child
/// before and including the sentinel.
private func answer(_ query: String, startup: StartupSettings = StartupSettings()) throws -> String {
    let pane = try readyHexPane(query + sentinelQuery, startup: startup)
    defer { pane.close() }
    waitUntil { (try? pane.hexScreen().hasSuffix(sentinel)) ?? false }
    return try pane.hexScreen()
}

/// YEN's default theme (yen-terminal/customizations/themes/YEN): the
/// foreground, background, cursor color and palette entry 1 the 1.313 app
/// answers with.
private let yenTheme = PaneTheme(
    foreground: RGBColor(red: 0xff, green: 0xff, blue: 0xff),
    background: RGBColor(red: 0x26, green: 0x2b, blue: 0x36),
    cursor: RGBColor(red: 0xff, green: 0x51, blue: 0x00),
    palette: [1: RGBColor(red: 0xe0, green: 0x6c, blue: 0x75)])

@Suite("Modes the pane sets when it creates its terminal")
struct StartupModeTests {
    // AQR-mode-2027: 1.313 answers set (1), because grapheme-width-method
    // defaults to unicode.
    @Test func graphemeClusteringIsSet() throws {
        #expect(try answer("\\e[?2027$p") == hex("\(esc)[?2027;1$y") + sentinel)
    }

    // AQR-decrqss-cursor-style: 1.313 starts with a blinking cursor, so DEC
    // mode 12 is set and DECRQSS answers a blinking block (1).
    @Test func cursorBlinkingIsSet() throws {
        #expect(try answer("\\e[?12$p") == hex("\(esc)[?12;1$y") + sentinel)
        #expect(try answer("\\eP$q q\\e\\\\") == hex("\(esc)P1$r1 q\(esc)\\") + sentinel)
    }

    // grapheme-width-method = legacy and cursor-style-blink = false leave
    // both modes reset (2), so the pane passes the host's settings through.
    @Test func hostSettingsTurnBothModesOff() throws {
        let off = StartupSettings(graphemeClustering: false, cursorBlink: false)
        #expect(try answer("\\e[?2027$p", startup: off) == hex("\(esc)[?2027;2$y") + sentinel)
        #expect(try answer("\\e[?12$p", startup: off) == hex("\(esc)[?12;2$y") + sentinel)
    }

    // The modes are reset defaults, as Termio.zig's default_modes are, so a
    // full reset (RIS) keeps them.
    @Test func modesSurviveAFullReset() throws {
        #expect(try answer("\\ec\\e[?2027$p\\e[?12$p")
            == hex("\(esc)[?2027;1$y") + hex("\(esc)[?12;1$y") + sentinel)
    }
}

@Suite("The theme answers the color queries")
struct StartupThemeTests {
    // AQR-color-foreground, -background, -cursor and -palette-1.
    @Test func themeColorsAnswer() throws {
        let theme = StartupSettings(theme: yenTheme)
        #expect(try answer("\\e]10;?\\e\\\\", startup: theme)
            == hex("\(esc)]10;rgb:ffff/ffff/ffff\(esc)\\") + sentinel)
        #expect(try answer("\\e]11;?\\e\\\\", startup: theme)
            == hex("\(esc)]11;rgb:2626/2b2b/3636\(esc)\\") + sentinel)
        #expect(try answer("\\e]12;?\\e\\\\", startup: theme)
            == hex("\(esc)]12;rgb:ffff/5151/0000\(esc)\\") + sentinel)
        #expect(try answer("\\e]4;1;?\\e\\\\", startup: theme)
            == hex("\(esc)]4;1;rgb:e0e0/6c6c/7575\(esc)\\") + sentinel)
    }

    // A palette entry the theme does not name keeps the library's default.
    @Test func unnamedPaletteEntriesKeepTheDefault() throws {
        let plain = try answer("\\e]4;2;?\\e\\\\")
        let themed = try answer("\\e]4;2;?\\e\\\\", startup: StartupSettings(theme: yenTheme))
        #expect(plain.hasPrefix(hex("\(esc)]4;2;rgb:")))
        #expect(themed == plain)
    }

    // No theme keeps the library defaults: no default foreground,
    // background or cursor color to report, and the built-in palette.
    @Test func noThemeKeepsTheLibraryDefaults() throws {
        #expect(try answer("\\e]10;?\\e\\\\") == sentinel)
        #expect(try answer("\\e]11;?\\e\\\\") == sentinel)
        #expect(try answer("\\e]12;?\\e\\\\") == sentinel)
        #expect(try answer("\\e]4;1;?\\e\\\\") == hex("\(esc)]4;1;rgb:cccc/6666/6666\(esc)\\") + sentinel)
    }
}
