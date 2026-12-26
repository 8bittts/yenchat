import CoreText
import Foundation
import Testing
@testable import YenVT

struct FontFeatureSettingTests {
    private func read(_ text: String) -> ConfigurationFile {
        ConfigurationFile(text, source: "fixture/config.yen")
    }

    private func tokens(_ file: ConfigurationFile, defaults: Bool = false) -> [String] {
        file.fontFeatures.resolved(includingDefaults: defaults).map {
            "\(String(decoding: $0.tag, as: UTF8.self))=\($0.value)"
        }
    }

    @Test func missingKeyAndUnknownKeysLeaveOnlyTheShaperDefault() {
        let file = read("font-family = Menlo\nfont-features = -liga\nother=+kern")
        #expect(file.entries.map(\.key) == ["font-family", "font-features", "other"])
        #expect(file.diagnostics.isEmpty)
        #expect(tokens(file).isEmpty)
        #expect(tokens(file, defaults: true) == ["liga=1"])
    }

    @Test func repeatsAppendAfterDefaultsAndResetsClearAllUserFeatures() {
        let text = "font-feature = -liga, +kern\r\nfont-feature = kern off, zz99=4"
        let file = read(text)
        #expect(tokens(file, defaults: true) == ["liga=1", "liga=0", "kern=1", "kern=0", "zz99=4"])
        for reset in ["", "\"\""] {
            let cleared = text + "\nfont-feature = " + reset
            #expect(tokens(read(cleared), defaults: true) == ["liga=1"])
            #expect(tokens(read(cleared + "\nfont-feature=-calt")) == ["calt=0"])
        }
    }

    @Test func bareKeyDiagnosesWithoutResetAndInvalidItemsRecoverAtCommas() {
        let file = read("font-feature=+kern\nfont-feature\nfont-feature=sht,toolong,-kern 1,+kern=1,,liga=o,aalt=ofn,last")
        #expect(file.diagnostics.map(\.origin.line) == [2])
        #expect(file.diagnostics.first?.origin.source == "fixture/config.yen")
        #expect(file.diagnostics.map(\.issue) == [.fontFeatureValueRequired])
        #expect(tokens(file) == ["kern=1", "last=1"])
    }

    @Test func pinnedFeatureListHandlesQuotesKeywordsAndNumericBoundaries() {
        let text = """
        font-feature = kern, kern on , +kern, "kern" = 1,kern    off, -'kern' , "kern"=0
        font-feature = aalt=2, 'aalt'\t2, aalt=2x, toolong, sht, -kern 1, -kern on, aalt=o, aalt=ofn,last
        font-feature = "cv01" = 03, 'k'e'r'n' OfF , cv02==4,cv03=,cv04=2 ,cv05=4294967295,cv06=99999999999,xxxx
        """
        let file = read(text)
        #expect(file.diagnostics.isEmpty)
        #expect(tokens(file) == [
            "kern=1", "kern=1", "kern=1", "kern=1", "kern=0", "kern=0", "kern=0",
            "aalt=2", "aalt=2", "last=1", "cv01=3", "kern=0", "cv02=4", "cv03=1",
            "cv05=4294967295", "xxxx=1"
        ])
    }

    @Test func featureTagsCountBytesAndPreserveCase() {
        let file = read("font-feature=éé,abc,SS01,ss01,cv07=4294967296,ABCD")
        #expect(tokens(file) == ["éé=1", "SS01=1", "ss01=1", "ABCD=1"])
    }

    @Test func coreTextUsesConfiguredAlternatesOnlyOnTheCopiedFont() throws {
        let root = try #require(ProcessInfo.processInfo.environment["YEN_VT_SCRATCH"])
        let url = URL(fileURLWithPath: root).appendingPathComponent("JetBrainsMono-Regular.ttf")
        let provider = try #require(CGDataProvider(url: url as CFURL))
        let face = try #require(CGFont(provider))
        let font = CTFontCreateWithGraphicsFont(face, 13, nil, nil)
        func shape(_ text: String) throws -> [CGGlyph] {
            let settings: [[String: Any]] = try read(text).fontFeatures.resolved().map { feature in
                let tag = try #require(String(bytes: feature.tag, encoding: .ascii))
                let value = try #require(Int32(exactly: feature.value))
                return [kCTFontOpenTypeFeatureTag as String: tag, kCTFontOpenTypeFeatureValue as String: value]
            }
            let descriptor = CTFontDescriptorCreateWithAttributes([kCTFontFeatureSettingsAttribute: settings] as CFDictionary)
            let copy = CTFontCreateCopyWithAttributes(font, 13, nil, descriptor)
            return GlyphRun.shape("->", font: copy)
        }
        #expect(try shape("") == [1742, 881])
        #expect(try shape("font-feature = -calt").isEmpty)
        #expect(try shape("font-feature = -calt\nfont-feature =") == [1742, 881])
        #expect(GlyphRun.shape("->", font: font) == [1742, 881])
    }
}
