/// The wallpaper controls shown in Settings. Equal values need no redraw.
struct WallpaperControlsState: Equatable {
    var perDesktop = false
    var isMuted = true
    var isPaused = false
    var hasAnyWallpaper = false
    /// The wallpaper the source buttons replace; nil when that desktop has none.
    var fileName: String?
    /// A Demo download or a Photos shuffle that is still running.
    var activity: WallpaperActivity?
    /// The last failure, kept until the next source or Remove, so a failure
    /// while Settings is closed shows when it opens.
    var issue: WallpaperIssue?
}

/// A source request that takes time.
enum WallpaperActivity: Equatable {
    case loadingDemo
    case shufflingPhotos

    var message: String {
        switch self {
        case .loadingDemo: "Loading Demo…"
        case .shufflingPhotos: "Shuffling Photos…"
        }
    }
}

/// Why the last source or the playback failed, as the Settings row says it.
enum WallpaperIssue: Equatable {
    case photos(PhotosShuffleFailure)
    case demoUnavailable(String)
    case unsupportedFile
    case playbackFailed(fileName: String, reason: String)

    var text: String {
        switch self {
        case .photos(let failure): failure.message
        case .demoUnavailable(let reason): reason
        case .unsupportedFile: "That file is not one YEN plays. Choose a .gif, .mp4, .mov or .m4v file."
        case .playbackFailed(let fileName, let reason): "\(fileName) did not play. \(reason)"
        }
    }

    /// The button that fixes the failure, when one exists outside the row's own buttons.
    var action: WallpaperIssueAction? {
        self == .photos(.accessDenied) ? .openPhotosSettings : nil
    }
}

enum WallpaperIssueAction: Equatable {
    case openPhotosSettings

    var title: String { "Open Settings" }

    var accessibilityHint: String { "Opens Photos in System Settings, Privacy and Security" }

    var urlCandidates: [String] {
        [
            "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_Photos",
            "x-apple.systempreferences:com.apple.preference.security?Privacy_Photos",
        ]
    }
}

/// The Moving Wallpaper row's second line.
enum WallpaperRowStatus {
    static let idleHint = "Play a video or GIF behind your desktop icons."

    static func hint(for state: WallpaperControlsState) -> String {
        state.activity?.message ?? idleHint
    }
}
