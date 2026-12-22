import Foundation
import Testing
@testable import YEN

@MainActor
struct BackgroundImageScopePreferencesTests {
    @Test func theScopeOfTheBackgroundImageIsLoadedAndStored() throws {
        let controller = SettingsController.shared
        let defaults = UserDefaults.standard
        let key = "com.yenchat.yen.backgroundImage.scope"
        let original = defaults.object(forKey: key)
        defer {
            defaults.set(original, forKey: key)
            controller.loadWorkspacePreferences()
        }

        try withSettingsConfigFile { _ in
            defaults.set("whole-window", forKey: key)
            controller.loadWorkspacePreferences()
            #expect(controller.backgroundImageScope == .wholeWindow)

            controller.backgroundImageScope = .eachSplit
            #expect(defaults.string(forKey: key) == "each-split")

            controller.backgroundImageScope = .wholeWindow
            defaults.set("not-a-scope", forKey: key)
            controller.loadWorkspacePreferences()
            #expect(controller.backgroundImageScope == .eachSplit)
        }
    }
}
