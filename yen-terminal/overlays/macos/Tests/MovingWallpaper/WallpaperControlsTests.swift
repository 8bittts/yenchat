import AppKit
import Testing
@testable import YEN

/// The Settings wallpaper buttons: Demo, Remove, and the state the row shows,
/// failures and loading included.
@MainActor
@Suite(.serialized)
struct WallpaperControlsTests {
    private let fixture: WallpaperFixture
    private let unsupported = URL(filePath: "/tmp/notes.txt")

    init() throws {
        fixture = try WallpaperFixture()
        try #require(!NSScreen.screens.isEmpty)
    }

    /// A manager and the number of times it told the Settings row to look again.
    private func manager(_ body: (WallpaperManager, () -> Int) throws -> Void) rethrows {
        let manager = WallpaperManager(persistenceStore: fixture.store)
        defer { manager.tearDown() }
        var changes = 0
        manager.onChange = { changes += 1 }
        try body(manager) { changes }
    }

    // MARK: - Demo

    @Test func aPickedVideoIsCopiedAndAFailedCopyGivesItsReason() async throws {
        let movie = Data("frames".utf8)
        let source = try fixture.folder.file("clip.mov", movie)
        let caches = fixture.folder.url.appendingPathComponent("picked")
        let pick = try #require(NSItemProvider(contentsOf: source))

        guard case .video(let copy) = await PhotosService.copy(pick, to: caches) else {
            Issue.record("the video was not copied")
            return
        }
        #expect(copy.deletingLastPathComponent().path == caches.path)
        #expect(copy.pathExtension == "mov")
        #expect(try Data(contentsOf: copy) == movie)

        #expect(await PhotosService.copy(NSItemProvider(), to: caches) == .failed(.exportFailed))
    }

    /// The Settings row names the copy while it runs and the failure after it.
    @Test func aPickShowsItsProgressAndANewerChoiceWins() async throws {
        let manager = WallpaperManager(persistenceStore: fixture.store)
        defer { manager.tearDown() }
        var shown: [WallpaperActivity?] = []
        manager.onChange = { shown.append(manager.controlsState.activity) }

        manager.setPhotosPick(NSItemProvider(), on: nil)
        let deadline = Date().addingTimeInterval(10)
        while manager.controlsState.issue == nil, Date() < deadline { try await Task.sleep(for: .milliseconds(20)) }
        #expect(shown.contains(.copyingVideo))
        #expect(manager.controlsState.issue == .photos(.exportFailed))
        #expect(manager.controlsState.activity == nil)

        let late = try #require(NSItemProvider(contentsOf: fixture.otherWallpaper))
        manager.setPhotosPick(late, on: nil)
        manager.setWallpaper(url: fixture.wallpaper)
        try await Task.sleep(for: .milliseconds(200))
        #expect(manager.controlsState.fileName == fixture.wallpaper.lastPathComponent)
        #expect(manager.controlsState.issue == nil)
    }

    @Test func demoPicksEveryOtherClipAndNeverTheSameAgain() {
        var generator = SystemRandomNumberGenerator()
        for current in DemoWallpapers.fileNames {
            let seen = Set((0..<500).map { _ in DemoWallpapers.next(after: current, using: &generator) })
            #expect(seen == Set(DemoWallpapers.fileNames).subtracting([current]))
            #expect(WallpaperFileType.detect(for: URL(filePath: "/tmp/\(current)")) != nil, "\(current)")
        }
    }

    @Test func aDownloadedClipLandsInTheCache() async throws {
        let cache = fixture.folder.url.appendingPathComponent("Demo")
        let body = Data("clip".utf8)
        let session = DemoStubProtocol.session(status: 200, body: body)

        let outcome = await DemoWallpapers.download("test-01.mp4", into: cache, session: session)

        let file = cache.appendingPathComponent("test-01.mp4")
        #expect(outcome == .video(file))
        #expect(try Data(contentsOf: file) == body)
        #expect(DemoWallpapers.cachedURL("test-01.mp4", in: cache) == file)
        #expect(DemoStubProtocol.lastURL == URL(string: "https://yen.chat/videos/test-01.mp4"))
    }

    @Test func aFailedDownloadLeavesNothingBehind() async {
        let cache = fixture.folder.url.appendingPathComponent("Demo")
        let session = DemoStubProtocol.session(status: 404, body: Data("Not Found".utf8))

        let outcome = await DemoWallpapers.download("test-02.mp4", into: cache, session: session)

        guard case .failed = outcome else {
            Issue.record("a 404 must fail, got \(outcome)")
            return
        }
        #expect(DemoWallpapers.cachedURL("test-02.mp4", in: cache) == nil)
    }

    @Test func aCancelledRequestNeverStarts() async {
        let requests = WallpaperRequestCoordinator()
        var started = false
        let task = requests.start { _ in started = true }
        requests.cancel()
        await task.value
        #expect(!started)
    }

    @Test func theCacheKeepsEveryFileAWallpaperUsesAndEveryNewOne() throws {
        let cache = fixture.folder.url
        let removed = CacheJanitor.pruneUnreferenced(
            directory: cache,
            referencedPaths: [cache.resolvingSymlinksInPath().appendingPathComponent("loop.gif").path],
            modifiedBefore: .distantFuture
        )
        #expect(removed == 1)
        #expect(try FileManager.default.contentsOfDirectory(atPath: cache.path) == ["loop.gif"])

        // An export that ends after the engine started is not in use yet.
        #expect(CacheJanitor.pruneUnreferenced(directory: cache, referencedPaths: [], modifiedBefore: .distantPast) == 0)
    }

    // MARK: - The row's caution and hint

    @Test func everyFailureHasItsCautionAndOnlyPhotosAccessHasAButton() {
        let photos: [WallpaperIssue] = [.photos(.noVideos), .photos(.exportFailed), .photos(.accessDenied)]
        #expect(photos.allSatisfy { !$0.text.isEmpty })
        #expect(photos.compactMap(\.action?.pane) == [.privacyPhotos])
        #expect(WallpaperIssue.photos(.accessDenied).action != nil)
        for (issue, text) in [
            (.playbackFailed(fileName: "loop.mp4", reason: "The wallpaper file is missing."), "loop.mp4 did not play. The wallpaper file is missing."),
            (.demoUnavailable("Try again later."), "Try again later."),
            (.unsupportedFile, "That file is not one YEN plays. Choose a .gif, .mp4, .mov or .m4v file."),
        ] as [(WallpaperIssue, String)] {
            #expect(issue.text == text)
            #expect(issue.action == nil)
        }
    }

    @Test func theHintShowsTheLoadingStateWhileARequestRuns() {
        var state = WallpaperControlsState()
        #expect(WallpaperRowStatus.hint(for: state) == WallpaperRowStatus.idleHint)
        state.activity = .loadingDemo
        #expect(WallpaperRowStatus.hint(for: state) == "Loading Demo…")
        state.activity = .shufflingPhotos
        #expect(WallpaperRowStatus.hint(for: state) == "Shuffling Photos…")
        // A failure is the caution's text, not the hint.
        state.activity = nil
        state.issue = .unsupportedFile
        #expect(WallpaperRowStatus.hint(for: state) == WallpaperRowStatus.idleHint)
    }

    /// A modal alert would hang this test.
    @Test func anUnsupportedFileIsTheRowsCautionAndNoAlert() {
        manager { manager, changes in
            manager.setWallpaper(url: unsupported)
            #expect(manager.controlsState.issue == .unsupportedFile)
            #expect(manager.controlsState.fileName == nil)
            #expect(changes() > 0, "the Settings row must hear about the failure")

            manager.setWallpaper(url: fixture.wallpaper)
            #expect(manager.controlsState.issue == nil)
            #expect(manager.controlsState.fileName == "loop.gif")

            manager.setWallpaper(url: unsupported)
            manager.clearCurrentWallpaper()
            #expect(manager.controlsState.issue == nil, "Remove clears the caution")
        }
    }

    // MARK: - Remove and playback

    @Test func removeInPerDesktopModeClearsOnlyTheCurrentDesktop() throws {
        let display = try #require(NSScreen.screens.first?.displayUUID)
        let (first, second) = (DesktopKey(display: display, spaceID: 1501), DesktopKey(display: display, spaceID: 1502))
        fixture.save([first: fixture.wallpaper, second: fixture.otherWallpaper])
        let live = WallpaperFixture.snapshot(display: display, spaces: [1501, 1502], current: 1502)
        let manager = WallpaperManager(persistenceStore: fixture.store, spacesSnapshot: { live })
        defer { manager.tearDown() }
        #expect(manager.controlsState.perDesktop)
        #expect(manager.controlsState.fileName == "other.gif")
        manager.setWallpaper(url: unsupported)

        manager.clearCurrentWallpaper()

        #expect(manager.controlsState.issue == nil)
        #expect(fixture.saved == [first: "loop.gif"])
        #expect(manager.controlsState.fileName == nil)
        #expect(manager.controlsState.hasAnyWallpaper)
    }

    @Test func removeInAllDesktopsModeClearsEverythingAndReportsIt() {
        manager { manager, changes in
            manager.setWallpaper(url: fixture.wallpaper)
            #expect(!fixture.saved.isEmpty)
            let before = changes()

            manager.clearCurrentWallpaper()

            #expect(manager.controlsState == WallpaperControlsState())
            #expect(fixture.saved.isEmpty)
            #expect(changes() > before, "the Settings row must hear about the removal")
        }
    }

    @Test func eachPlaybackButtonGoesOnAndOffAndReportsIt() {
        manager { manager, changes in
            manager.setWallpaper(url: fixture.wallpaper)
            for (press, shows) in [
                (manager.togglePause, \.isPaused), (manager.toggleMute, \.isMuted), (manager.togglePerDesktop, \.perDesktop),
            ] as [(() -> Void, KeyPath<WallpaperControlsState, Bool>)] {
                let (before, heard) = (manager.controlsState[keyPath: shows], changes())
                press()
                #expect(manager.controlsState[keyPath: shows] != before, "\(shows)")
                #expect(changes() > heard, "\(shows)")
                press()
                #expect(manager.controlsState[keyPath: shows] == before, "\(shows)")
            }
        }
    }
}

/// Answers every request with one fixed response, and records the URL asked for.
final class DemoStubProtocol: URLProtocol {
    nonisolated(unsafe) static var status = 200
    nonisolated(unsafe) static var body = Data()
    nonisolated(unsafe) static var lastURL: URL?

    static func session(status: Int, body: Data) -> URLSession {
        self.status = status
        self.body = body
        lastURL = nil
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [DemoStubProtocol.self]
        return URLSession(configuration: configuration)
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let url = request.url!
        Self.lastURL = url
        let response = HTTPURLResponse(url: url, statusCode: Self.status, httpVersion: "HTTP/1.1", headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Self.body)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}
