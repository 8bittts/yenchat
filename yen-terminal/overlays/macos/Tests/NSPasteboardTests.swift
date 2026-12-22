import AppKit
import Testing
@testable import YEN

struct NSPasteboardTypeExtensionTests {
    /// Other apps look for these types, not for the MIME name that a program in a pane uses.
    @Test(arguments: [("text/plain", NSPasteboard.PasteboardType.string), ("text/html", .html), ("image/png", .png)])
    func aMIMETypeBecomesTheTypeOfMacOS(mime: String, type: NSPasteboard.PasteboardType) {
        #expect(NSPasteboard.PasteboardType(mimeType: mime) == type)
    }
}
