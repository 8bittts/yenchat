// The linked library is the pinned release, and the stability page's
// version rule holds at startup.
import Testing
@testable import YenVT

@Suite("Library")
struct LibraryTests {
    @Test func linkedLibraryIsThePinnedRelease() throws {
        try VTLibrary.bootstrap()
        try VTLibrary.checkCompatibility()
        #expect(VTLibrary.headerVersion == VTLibrary.pinnedVersion)
        #expect(VTLibrary.linkedVersion.hasPrefix(VTLibrary.pinnedVersion))
    }
}
