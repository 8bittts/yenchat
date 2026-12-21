import Foundation

/// Deletes Moving Wallpaper cache files that no wallpaper can use. Pure file
/// IO — the caller decides when to run (on engine start).
enum CacheJanitor {

    /// Delete what the retired YouTube source left in Application Support: the
    /// cached YouTube videos and the downloaded yt-dlp binary. Nothing else is
    /// touched. A saved YouTube wallpaper no longer loads
    /// (`WallpaperPersistedRecord`), so no wallpaper refers to these files.
    /// Safe to call from any actor.
    static func removeRetiredYouTubeFiles(
        cache: URL = MovingWallpaperPaths.youtubeCache,
        binary: URL = MovingWallpaperPaths.ytdlpBinary,
        fileManager: FileManager = .default
    ) {
        try? fileManager.removeItem(at: cache)
        try? fileManager.removeItem(at: binary)
    }

    /// Delete files in `directory` not referenced by any live wallpaper. This
    /// only removes genuinely orphaned files (no assignment points at them),
    /// so it is safe for the Photos picker/shuffle
    /// caches whose files can't otherwise be recovered — there is nothing to
    /// recover for a file no wallpaper uses. Bounds their otherwise-unbounded
    /// growth (picker exports use unique UUID names and never dedup).
    @discardableResult
    static func pruneUnreferenced(
        directory: URL,
        referencedPaths: Set<String>,
        modifiedBefore cutoff: Date = .distantFuture,
        fileManager: FileManager = .default
    ) -> Int {
        guard let entries = try? fileManager.contentsOfDirectory(
            at: directory,
            includingPropertiesForKeys: [.contentModificationDateKey],
            options: [.skipsHiddenFiles, .skipsPackageDescendants]
        ) else {
            return 0
        }

        let referencedResolved = Set(referencedPaths.map { resolvedPath(URL(filePath: $0)) })

        var deleted = 0
        for url in entries where !referencedResolved.contains(resolvedPath(url)) {
            // A file written after the cutoff may be an export still in progress.
            let modified = (try? url.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate
            guard let modified, modified < cutoff else { continue }
            if (try? fileManager.removeItem(at: url)) != nil { deleted += 1 }
        }
        return deleted
    }

    /// Resolve symlinks so two spellings of one file compare equal
    /// (e.g. /var vs /private/var).
    private static func resolvedPath(_ url: URL) -> String {
        url.resolvingSymlinksInPath().path(percentEncoded: false)
    }

    /// Prune orphaned Photos picker/shuffle cache files not referenced by a live
    /// wallpaper. Safe to call from any actor.
    static func pruneUnreferencedPhotosCaches(referencedPaths: Set<String>, modifiedBefore cutoff: Date) {
        pruneUnreferenced(directory: MovingWallpaperPaths.photosPickerCache, referencedPaths: referencedPaths, modifiedBefore: cutoff)
        pruneUnreferenced(directory: MovingWallpaperPaths.photosShuffleCache, referencedPaths: referencedPaths, modifiedBefore: cutoff)
    }
}
