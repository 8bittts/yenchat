import Testing
@testable import YEN

/// The whole-window wallpaper keeps every surface transparent with a runtime config.
/// The core replaces that config on one surface when it reloads the surface from the
/// app config, which it does each time the color scheme of the surface changes.
struct WholeWindowBackgroundConfigChangeTests {
    private typealias Change = WholeWindowBackgroundConfigChange

    private let appConfig = Change.SurfaceBackground(backgroundOpacity: 1, backgroundImageOpacity: 1)
    private let override = Change.SurfaceBackground(backgroundOpacity: 0, backgroundImageOpacity: 0)

    @Test func anAppConfigChangeSyncsTheWindow() {
        #expect(Change.action(scope: .app, overrideActive: true, applied: appConfig) == .syncWindow)
        #expect(Change.action(scope: .app, overrideActive: false, applied: appConfig) == .syncWindow)
    }

    @Test func aSurfaceReloadedFromTheAppConfigGetsTheOverrideAgain() {
        #expect(
            Change.action(scope: .surface(inWindow: true), overrideActive: true, applied: appConfig)
                == .reapplyOverride
        )
    }

    @Test func aSurfaceThatKeepsOnlyOneOfTheTwoValuesGetsTheOverrideAgain() {
        let opaqueSurface = Change.SurfaceBackground(backgroundOpacity: 0.8, backgroundImageOpacity: 0)
        let visibleImage = Change.SurfaceBackground(backgroundOpacity: 0, backgroundImageOpacity: 1)

        for applied in [opaqueSurface, visibleImage] {
            #expect(
                Change.action(scope: .surface(inWindow: true), overrideActive: true, applied: applied)
                    == .reapplyOverride
            )
        }
    }

    @Test func theAnswerToOurOwnUpdateIsIgnored() {
        // Applying the runtime config posts a change for that surface. Asking for the
        // override again there would never stop.
        #expect(
            Change.action(scope: .surface(inWindow: true), overrideActive: true, applied: override) == .ignore
        )
    }

    @Test func aSurfaceOfAnotherWindowIsIgnored() {
        #expect(
            Change.action(scope: .surface(inWindow: false), overrideActive: true, applied: appConfig) == .ignore
        )
    }

    @Test func aSurfaceChangeIsIgnoredWhileTheOverrideIsOff() {
        #expect(
            Change.action(scope: .surface(inWindow: true), overrideActive: false, applied: appConfig) == .ignore
        )
    }

    @Test func aSurfaceChangeWithNoConfigIsIgnored() {
        #expect(Change.action(scope: .surface(inWindow: true), overrideActive: true, applied: nil) == .ignore)
    }
}
