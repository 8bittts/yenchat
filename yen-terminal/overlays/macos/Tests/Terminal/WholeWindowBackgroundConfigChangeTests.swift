import Testing
@testable import YEN

/// The whole-window wallpaper keeps every surface transparent with a runtime config.
/// The core replaces that config on one surface when it reloads the surface from the
/// app config, which it does each time the color scheme of the surface changes.
struct WholeWindowBackgroundConfigChangeTests {
    private typealias Change = WholeWindowBackgroundConfigChange

    @Test func onlyASurfaceThatLostTheTransparencyGetsItAgain() {
        let config = Change.SurfaceBackground(backgroundOpacity: 1, backgroundImageOpacity: 1)
        let transparent = Change.SurfaceBackground(backgroundOpacity: 0, backgroundImageOpacity: 0)
        let opaque = Change.SurfaceBackground(backgroundOpacity: 0.8, backgroundImageOpacity: 0)
        let withImage = Change.SurfaceBackground(backgroundOpacity: 0, backgroundImageOpacity: 1)
        let cases: [(scope: Change.Scope, active: Bool, applied: Change.SurfaceBackground?, action: Change)] = [
            (.app, true, config, .syncWindow),
            (.app, false, config, .syncWindow),
            (.surface(inWindow: true), true, config, .reapplyOverride),
            (.surface(inWindow: true), true, opaque, .reapplyOverride),
            (.surface(inWindow: true), true, withImage, .reapplyOverride),
            // YEN's own update posts this change. To apply it again would never stop.
            (.surface(inWindow: true), true, transparent, .ignore),
            (.surface(inWindow: true), true, nil, .ignore),
            (.surface(inWindow: true), false, config, .ignore),
            (.surface(inWindow: false), true, config, .ignore),
        ]
        for change in cases {
            #expect(
                Change.action(scope: change.scope, overrideActive: change.active, applied: change.applied) == change.action,
                "\(change)"
            )
        }
    }
}
