import AppKit
import YENKit
import UniformTypeIdentifiers

extension NSPasteboard.PasteboardType {
    /// Initialize a pasteboard type from a MIME type string
    init?(mimeType: String) {
        // Explicit mappings for common MIME types
        switch mimeType {
        case "text/plain":
            self = .string
            return
        default:
            break
        }

        // Try to get UTType from MIME type
        guard let utType = UTType(mimeType: mimeType) else {
            // Fallback: use the MIME type directly as identifier
            self.init(mimeType)
            return
        }

        // Use the UTType's identifier
        self.init(utType.identifier)
    }
}

extension NSPasteboard {
    /// The pasteboard to used for YEN selection.
    static var yenSelection: NSPasteboard = {
        NSPasteboard(name: .init("com.yenchat.yen.selection"))
    }()

    private static let directImageFileTypes: [(type: NSPasteboard.PasteboardType, ext: String)] = [
        (.png, "png"),
        (.init(UTType.gif.identifier), "gif"),
        (.init(UTType.jpeg.identifier), "jpg"),
    ]
    private static let opinionatedClipboardImageDirectoryName = "com.yenchat.yen.clipboard-images"
    private static let opinionatedClipboardImagePrefix = "com.yenchat.yen.clipboard-image-"
    private static let opinionatedClipboardImageMaximumAge: TimeInterval = 60 * 60 * 24

    func hasOpinionatedStringContents() -> Bool {
        if let urls = readObjects(forClasses: [NSURL.self]) as? [URL],
           urls.contains(where: { url in
            (try? url.checkResourceIsReachable()) == true
        }) {
            return true
        }

        if let string = self.string(forType: .string),
           !string.isEmpty {
            return true
        }

        if Self.directImageFileTypes.contains(where: { availableType(from: [$0.type]) != nil }) {
            return true
        }

        return NSImage(pasteboard: self) != nil
    }

    /// Gets the contents of the pasteboard as a string following a specific set of semantics.
    /// Does these things in order:
    /// - Tries to get the absolute filesystem path of the file in the pasteboard if there is one and ensures the file path is properly escaped.
    /// - Tries to get any string from the pasteboard.
    /// - Tries to materialize raw image clipboard contents as a temporary local file path.
    /// If all of the above fail, returns None.
    func getOpinionatedStringContents() -> String? {
        let strings = (pasteboardItems ?? []).compactMap { item in
            if let plist = item.propertyList(forType: .fileURL),
               let fileURL = NSURL(pasteboardPropertyList: plist, ofType: .fileURL) as URL?,
               fileURL.isFileURL,
               (try? fileURL.checkResourceIsReachable()) == true {
                return YEN.Shell.escape(fileURL.path)
            } else {
                return item.string(forType: .string)
            }
        }

        if !strings.isEmpty {
            return strings.joined(separator: " ")
        }

        return clipboardImagePathContents()
    }

    private func clipboardImagePathContents() -> String? {
        for candidate in Self.directImageFileTypes {
            if let data = data(forType: candidate.type),
               let path = Self.writeClipboardImageData(data, ext: candidate.ext) {
                return YEN.Shell.escape(path)
            }
        }

        guard let image = NSImage(pasteboard: self),
              let tiffData = image.tiffRepresentation,
              let bitmap = NSBitmapImageRep(data: tiffData),
              let pngData = bitmap.representation(using: .png, properties: [:]),
              let path = Self.writeClipboardImageData(pngData, ext: "png") else {
            return nil
        }

        return YEN.Shell.escape(path)
    }

    static func opinionatedClipboardImageDirectoryURL(
        fileManager: FileManager = .default
    ) throws -> URL {
        let url = fileManager.temporaryDirectory
            .appendingPathComponent(opinionatedClipboardImageDirectoryName, isDirectory: true)
        try fileManager.createDirectory(at: url, withIntermediateDirectories: true)
        try fileManager.setAttributes([.posixPermissions: 0o700], ofItemAtPath: url.path)
        return url
    }

    private static func pruneStaleOpinionatedClipboardImageFiles(
        fileManager: FileManager = .default,
        now: Date = .init()
    ) {
        guard let rootURL = try? opinionatedClipboardImageDirectoryURL(fileManager: fileManager),
              let urls = try? fileManager.contentsOfDirectory(
                at: rootURL,
                includingPropertiesForKeys: [.contentModificationDateKey, .creationDateKey],
                options: [.skipsHiddenFiles]
              ) else {
            return
        }

        let cutoff = now.addingTimeInterval(-opinionatedClipboardImageMaximumAge)
        for url in urls where url.lastPathComponent.hasPrefix(opinionatedClipboardImagePrefix) {
            let values = try? url.resourceValues(
                forKeys: [.contentModificationDateKey, .creationDateKey]
            )
            let referenceDate = values?.contentModificationDate ?? values?.creationDate ?? .distantFuture
            if referenceDate < cutoff {
                try? fileManager.removeItem(at: url)
            }
        }
    }

    private static func writeClipboardImageData(_ data: Data, ext: String) -> String? {
        let fileManager = FileManager.default
        pruneStaleOpinionatedClipboardImageFiles(fileManager: fileManager)

        guard let rootURL = try? opinionatedClipboardImageDirectoryURL(fileManager: fileManager) else {
            return nil
        }

        let url = rootURL
            .appendingPathComponent("\(opinionatedClipboardImagePrefix)\(UUID().uuidString)")
            .appendingPathExtension(ext)

        do {
            try data.write(to: url, options: .atomic)
            try fileManager.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
            return url.path
        } catch {
            try? fileManager.removeItem(at: url)
            return nil
        }
    }

    /// The file URLs on the pasteboard, e.g. files copied in Finder.
    private var yenFileURLs: [URL] {
        (pasteboardItems ?? []).compactMap { item in
            guard let plist = item.propertyList(forType: .fileURL),
                  let url = NSURL(pasteboardPropertyList: plist, ofType: .fileURL) as URL?,
                  url.isFileURL else { return nil }
            return url
        }
    }

    /// The data for the given MIME type, if the pasteboard can serve it.
    ///
    /// The canonical "text/plain" type uses the opinionated string
    /// contents so that e.g. copying a file yields its escaped path;
    /// this matches what pasting into the terminal produces. Copied
    /// files are additionally served as "text/uri-list" (RFC 2483, the
    /// type X11/Wayland clipboards carry file copies under). All other
    /// types are mapped through UTType.
    func yenData(forMime mime: String) -> Data? {
        switch mime {
        case "text/plain":
            guard let str = getOpinionatedStringContents() else { return nil }
            return Data(str.utf8)

        case "text/uri-list":
            let urls = yenFileURLs
            guard !urls.isEmpty else { return nil }
            return Data(urls.map { $0.absoluteString + "\r\n" }.joined().utf8)

        default:
            guard let type = NSPasteboard.PasteboardType(mimeType: mime) else { return nil }
            return data(forType: type)
        }
    }

    /// The MIME types available on the pasteboard, best-effort mapped
    /// from the pasteboard types. Types without a MIME mapping are not
    /// reported. This only inspects declared types and never reads data,
    /// since mode 5522 paste events must remain metadata-only.
    func yenAvailableMimes() -> [String] {
        var result: [String] = []
        var seen = Set<String>()
        let availableTypes = types ?? []
        let mimeType: (NSPasteboard.PasteboardType) -> String? = { type in
            guard let mime = UTType(type.rawValue)?.preferredMIMEType else { return nil }
            return mime == "text/plain;charset=utf-8" ? "text/plain" : mime
        }

        // Plain text and copied files can both be served as the canonical
        // text representation. Infer this from declared types so lazy
        // pasteboard providers are not asked for their contents.
        let hasFileURL = availableTypes.contains(.fileURL)
        let hasPlainText = hasFileURL || availableTypes.contains { type in
            mimeType(type) == "text/plain"
        }
        if hasPlainText {
            result.append("text/plain")
            seen.insert("text/plain")
        }

        // Copied files are additionally served as a URI list. The
        // generic mapping below never reports this since file URL
        // pasteboard types have no MIME type.
        if hasFileURL {
            result.append("text/uri-list")
            seen.insert("text/uri-list")
        }

        for type in availableTypes {
            guard let mime = mimeType(type),
                  !seen.contains(mime) else { continue }
            seen.insert(mime)
            result.append(mime)
        }

        return result
    }

    /// The pasteboard for the YEN enum type. Returns nil for locations
    /// macOS can't serve; callers report those as unsupported.
    static func yen(_ clipboard: yen_clipboard_e) -> NSPasteboard? {
        switch clipboard {
        case YEN_CLIPBOARD_STANDARD:
            return Self.general

        case YEN_CLIPBOARD_SELECTION:
            return Self.yenSelection

        case YEN_CLIPBOARD_PRIMARY:
            // macOS has no primary selection.
            return nil

        default:
            return nil
        }
    }
}
