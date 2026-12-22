import Foundation

/// The canonical form of an absolute local path that exists.
enum LocalPathResolver {
    static func canonicalPath(_ rawPath: String?) -> String? {
        guard let path = rawPath?.trimmedOrNil else { return nil }
        let expanded = NSString(string: path).expandingTildeInPath
        guard expanded.hasPrefix("/"), FileManager.default.fileExists(atPath: expanded) else { return nil }
        return URL(fileURLWithPath: expanded).resolvingSymlinksInPath().standardizedFileURL.path
    }
}
