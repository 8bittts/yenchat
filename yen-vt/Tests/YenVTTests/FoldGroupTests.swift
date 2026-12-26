import Testing
@testable import YenVT

struct FoldGroupTests {
    @Test func expansionsMatchOnlyWhenEveryScalarAgrees() {
        func key(_ scalar: Unicode.Scalar) -> BindingTrigger {
            .unicode(scalar, mods: 0)
        }
        #expect(key("\u{FB05}") == key("\u{FB06}"))
        #expect(key("\u{FB05}") != key("ß"))
        #expect(key("ß") != key("s"))
        #expect(key("\u{FB03}") != key("\u{FB04}"))
        #expect(key("\u{FB00}") != key("\u{FB03}"))
    }
}
