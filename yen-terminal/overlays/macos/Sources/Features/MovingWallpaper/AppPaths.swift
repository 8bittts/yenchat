import Foundation

/// Filesystem locations for the Moving Wallpaper caches.
/// All paths live under `~/Library/Application Support/<rootName>/`.
enum MovingWallpaperPaths {
    private static let rootName = (Bundle.main.bundleIdentifier ?? "com.yenchat.yen") + "/MovingWallpaper"

    static var applicationSupport: URL {
        URL.applicationSupportDirectory.appending(path: rootName, directoryHint: .isDirectory)
    }

    /// Cache directory for videos exported from Photos via the picker.
    static var photosPickerCache: URL {
        applicationSupport.appending(path: "Photos", directoryHint: .isDirectory)
    }

    /// Cache directory for randomly-shuffled Photos videos.
    static var photosShuffleCache: URL {
        applicationSupport.appending(path: "PhotosShuffle", directoryHint: .isDirectory)
    }

    /// The caches that keep a file only while a wallpaper uses it.
    static var photosCaches: [URL] { [photosPickerCache, photosShuffleCache] }

    /// Cache directory for the demo clips downloaded from yen.chat.
    static var demoCache: URL {
        applicationSupport.appending(path: "Demo", directoryHint: .isDirectory)
    }
}
