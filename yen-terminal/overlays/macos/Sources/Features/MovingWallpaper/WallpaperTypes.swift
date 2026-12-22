import Foundation
import UniformTypeIdentifiers

/// How wallpapers are assigned.
enum WallpaperMode: String {
    case allDesktops
    case perDesktop
}

/// Composite key for per-desktop wallpaper assignments.
struct DesktopKey: Hashable {
    /// The display's UUID. Its number can change each time it is connected, and
    /// a number that belongs to no display gives no UUID.
    let display: UUID
    let spaceID: UInt64

    /// Whether this is a display's all-desktops slot. Space ID 0 is that
    /// sentinel, never a real Space.
    var isAllDesktops: Bool { spaceID == 0 }

    /// The all-desktops slot of a display.
    init(display: UUID) {
        self.display = display
        self.spaceID = 0
    }

    init(display: UUID, spaceID: UInt64) {
        self.display = display
        self.spaceID = spaceID
    }
}

enum WallpaperFileType {
    case gif
    case video

    static func detect(for url: URL) -> WallpaperFileType? {
        switch url.pathExtension.lowercased() {
        case "gif": return .gif
        case "mov", "mp4", "m4v": return .video
        default: return nil
        }
    }

    /// The open panel's filter: exactly the extensions `detect` accepts.
    static let allowedContentTypes: [UTType] = ["gif", "mov", "mp4", "m4v"]
        .compactMap { UTType(filenameExtension: $0) }
}
