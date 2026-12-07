import Foundation

extension UserDefaults {
    static var yenSuite: String? {
        #if DEBUG
        ProcessInfo.processInfo.environment["YEN_USER_DEFAULTS_SUITE"]
        #else
        nil
        #endif
    }

    static var yen: UserDefaults {
        yenSuite.flatMap(UserDefaults.init(suiteName:)) ?? .standard
    }
}
