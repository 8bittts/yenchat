import AppKit
import Testing
@testable import YEN

struct InstalledFontTests {
    /// Every Mac has these fonts, so the plain lookup is safe and gives the expected face.
    @Test(arguments: ["Menlo", "Menlo-Bold", "Menlo Bold", "Helvetica Neue", "Monaco"])
    func anInstalledFontIsFoundByEachOfItsNames(name: String) throws {
        let font = try #require(NSFont.installed(name, size: 13))
        #expect(font == NSFont(name: name, size: 13))
    }

    /// No Mac has the first family.
    @Test(arguments: ["YenNoSuchFamily", ""])
    func aFontThatIsNotInstalledIsNotAsked(name: String) {
        #expect(NSFont.installed(name, size: 13) == nil)
    }
}
