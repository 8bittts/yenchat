// The linked library is the pinned release, and the stability page's
// version rule holds at startup.
import GhosttyVt
import Testing
@testable import YenVT

@Suite("Library")
struct LibraryTests {
    @Test func linkedLibraryIsThePinnedRelease() throws {
        try VTLibrary.bootstrap()
        try VTLibrary.checkCompatibility()
        #expect(VTLibrary.headerVersion == VTLibrary.pinnedVersion)
        #expect(VTLibrary.linkedVersion == VTLibrary.pinnedVersion)
    }

    // A frame makes many calls, and only a failure shows the name of one.
    @Test func aCallIsNamedOnlyWhenItFails() throws {
        var named = 0
        func name() -> String {
            named += 1
            return "terminal_get(1)"
        }
        try vt(GHOSTTY_SUCCESS, name())
        #expect(try vtValue(GHOSTTY_SUCCESS, name()))
        #expect(try !vtValue(GHOSTTY_NO_VALUE, name()))
        #expect(named == 0)
        let failure = VTError.result(call: "terminal_get(1)", code: GHOSTTY_INVALID_VALUE.rawValue)
        #expect(throws: failure) { try vt(GHOSTTY_INVALID_VALUE, name()) }
        #expect(throws: failure) { try vtValue(GHOSTTY_INVALID_VALUE, name()) }
        #expect(named == 2)
    }
}
