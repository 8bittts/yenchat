#if os(macOS)
import AppKit
import AVFoundation
import Foundation

struct NotificationSoundOption: Identifiable, Hashable, Sendable {
    let id: String
    let name: String
}

#if DEBUG
struct NotificationSoundPreferenceMutationCounts: Equatable, Sendable {
    var soundSelectionWrites: Int = 0
    var soundWhenFocusedWrites: Int = 0
    var bannerWhenFocusedWrites: Int = 0

    static let zero = NotificationSoundPreferenceMutationCounts()
}
#endif

/// Which YEN notification stream an alert belongs to. The name routes a click
/// on the banner; every stream plays the one alert sound.
enum NotificationService: String, CaseIterable, Identifiable {
    case general = "General"
    case build = "Build"
    case usage = "Usage"

    var id: String { rawValue }
}

/// Manages the one alert sound and its playback.
///
/// The stored sound is a stable ID:
///   - `none`
///   - `system:<encodedName>`
///   - `yen:jp-the-cat`, the one sound YEN ships (`JPTheCat` data asset)
///
/// Any other stored value, and a system sound this Mac does not have, is silence.
@MainActor
final class NotificationSoundManager: NSObject, AVAudioPlayerDelegate {
    static let shared = NotificationSoundManager()
    nonisolated static let silentSelectionID = "none"
    nonisolated static let jpTheCatSelectionID = "yen:jp-the-cat"
    nonisolated static let jpTheCatAssetName = "JPTheCat"
    /// Sounds YEN ships, listed before the system sounds in every pop-up.
    nonisolated static let builtInSounds = [NotificationSoundOption(id: jpTheCatSelectionID, name: "JP the Cat")]
    /// UserDefaults key for the alert sound.
    nonisolated static let soundKey = "YENNotificationSoundGeneral"

    private static let audioExtensionPriority: [String] = ["m4a", "aiff", "aif", "wav", "mp3", "caf"]
    private static let audioExtensions: Set<String> = Set(audioExtensionPriority)
    private static let storageComponentAllowedCharacters: CharacterSet = {
        CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-_.~"))
    }()

    /// Cached list of system sounds.
    private(set) var systemSounds: [NotificationSoundOption] = []

    // MARK: - Focus Behavior Preferences

    nonisolated static let soundWhenFocusedKey = "YENNotificationSoundWhenFocused"
    nonisolated static let bannerWhenFocusedKey = "YENNotificationBannerWhenFocused"

    var soundWhenFocused: Bool {
        get { (UserDefaults.standard.object(forKey: Self.soundWhenFocusedKey) as? Bool) ?? true }
        set {
#if DEBUG
            testPreferenceMutationCounts.soundWhenFocusedWrites += 1
#endif
            UserDefaults.standard.set(newValue, forKey: Self.soundWhenFocusedKey)
        }
    }

    var bannerWhenFocused: Bool {
        get { (UserDefaults.standard.object(forKey: Self.bannerWhenFocusedKey) as? Bool) ?? false }
        set {
#if DEBUG
            testPreferenceMutationCounts.bannerWhenFocusedWrites += 1
#endif
            UserDefaults.standard.set(newValue, forKey: Self.bannerWhenFocusedKey)
        }
    }

    /// The alert sound that is playing; the next alert stops it.
    private var activeSound: AVAudioPlayer?

    /// Sound currently playing as a preview in Settings.
    private var previewSound: AVAudioPlayer?

    /// Whether a preview sound is currently playing.
    private(set) var isPreviewPlaying: Bool = false

    private let fileManager = FileManager.default

    private enum SoundSelection: Equatable {
        case none
        case system(name: String)
        case builtIn(name: String)
    }

    private enum ResolvedSoundFileURL {
        case found(URL)
        case missing
    }

    private var resolvedFileURLCache: [String: ResolvedSoundFileURL] = [:]

#if DEBUG
    private var testPreferenceMutationCounts: NotificationSoundPreferenceMutationCounts = .zero
    private var testSoundFileURLResolutionSearchCount = 0
#endif

    private override init() {
        super.init()
        refreshSystemSounds()
    }

    // MARK: - Sound Discovery

    private static func uniqueSoundNames(from files: [String]) -> [String] {
        var names = Set<String>()
        for file in files {
            let ext = (file as NSString).pathExtension.lowercased()
            guard audioExtensions.contains(ext) else { continue }
            let baseName = (file as NSString).deletingPathExtension
            guard !baseName.hasPrefix(".") else { continue }
            names.insert(baseName)
        }
        return names.sorted()
    }

    private static func encodeStorageComponent(_ component: String) -> String {
        component.addingPercentEncoding(withAllowedCharacters: storageComponentAllowedCharacters) ?? component
    }

    private static func decodeStorageComponent(_ component: String) -> String? {
        component.removingPercentEncoding
    }

    private static func storedValue(for selection: SoundSelection) -> String {
        switch selection {
        case .none:
            return "none"
        case .system(let name):
            return "system:\(encodeStorageComponent(name))"
        case .builtIn(let name):
            return "yen:\(encodeStorageComponent(name))"
        }
    }

    private static func parseStoredValue(_ value: String) -> SoundSelection? {
        if value == "none" {
            return SoundSelection.none
        }

        let parts = value.split(separator: ":", omittingEmptySubsequences: false).map(String.init)
        guard parts.count == 2, let name = decodeStorageComponent(parts[1]) else { return nil }
        switch parts[0] {
        case "system":
            return .system(name: name)
        case "yen":
            guard builtInSounds.contains(where: { $0.id == "yen:\(name)" }) else { return nil }
            return .builtIn(name: name)
        default:
            return nil
        }
    }

    private static func displayName(for selection: SoundSelection) -> String {
        switch selection {
        case .none:
            return "None"
        case .system(let name):
            return name
        case .builtIn(let name):
            return builtInSounds.first { $0.id == "yen:\(name)" }?.name ?? "None"
        }
    }

    private func optionForSystemSound(named name: String) -> NotificationSoundOption {
        NotificationSoundOption(id: Self.storedValue(for: .system(name: name)), name: name)
    }

    /// The playable form of a selection ID, or `none`.
    ///
    /// A `system:<name>` ID only means something if that sound exists on this
    /// Mac; a sound macOS no longer ships would otherwise play silence while
    /// Settings still shows its name. Every read goes through here.
    private func canonicalSoundSelectionID(_ rawValue: String) -> String {
        let trimmed = rawValue.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let parsed = Self.parseStoredValue(trimmed) else { return Self.silentSelectionID }
        if case .system = parsed,
           !systemSounds.isEmpty,
           !systemSounds.contains(where: { $0.id == trimmed }) {
            return Self.silentSelectionID
        }
        return trimmed
    }

    func refreshSystemSounds() {
        let systemSoundsPath = "/System/Library/Sounds"
        resolvedFileURLCache.removeAll()
        guard let files = try? fileManager.contentsOfDirectory(atPath: systemSoundsPath) else {
            print("NotificationSoundManager: system sounds not found at \(systemSoundsPath)")
            systemSounds = []
            return
        }

        let names = Self.uniqueSoundNames(from: files)
        systemSounds = names.map(optionForSystemSound)
    }

    // MARK: - Sound Selection Access

    /// The alert sound ID. Returns `none` when nothing playable is stored.
    func soundName() -> String {
        guard let raw = UserDefaults.standard.string(forKey: Self.soundKey) else {
            return Self.silentSelectionID
        }
        return canonicalSoundSelectionID(raw)
    }

    /// Stores the alert sound.
    func setSoundName(_ selectionID: String) {
#if DEBUG
        testPreferenceMutationCounts.soundSelectionWrites += 1
#endif
        UserDefaults.standard.set(canonicalSoundSelectionID(selectionID), forKey: Self.soundKey)
    }

    /// Human-readable display name for a stored sound selection ID.
    func displayName(for selectionID: String) -> String {
        let canonicalID = canonicalSoundSelectionID(selectionID)
        guard let parsed = Self.parseStoredValue(canonicalID) else { return "None" }
        return Self.displayName(for: parsed)
    }

    // MARK: - Notification Sound Resolution

    /// Plays the alert sound and stops the one still playing.
    /// Returns `true` when playback started, `false` when the sound is None.
    func resolveAndPlay() -> Bool {
        let selectionID = soundName()
        guard selectionID != Self.silentSelectionID, let player = makePlayer(for: selectionID) else {
            return false
        }

        if let active = activeSound, active.isPlaying {
            active.stop()
            active.delegate = nil
        }

        player.delegate = self
        player.prepareToPlay()
        player.play()
        activeSound = player

        return true
    }

    // MARK: - Preview Playback (Settings)

    /// Play a sound for preview in Settings. Stops any current preview first.
    func playPreview(soundName selectionID: String) {
        stopPreview()

        if selectionID == Self.silentSelectionID { return }

        guard let player = makePlayer(for: selectionID) else { return }
        player.delegate = self
        player.prepareToPlay()
        player.play()
        previewSound = player
        isPreviewPlaying = true
    }

    /// Stop the current preview sound.
    func stopPreview() {
        previewSound?.stop()
        previewSound = nil
        isPreviewPlaying = false
    }

    // MARK: - AVAudioPlayerDelegate

    private func clearPlaybackReferences(for player: AVAudioPlayer) {
        if activeSound === player {
            activeSound = nil
        }
        if previewSound === player {
            previewSound = nil
            isPreviewPlaying = false
        }
    }

    nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        Task { @MainActor in
            self.clearPlaybackReferences(for: player)
        }
    }

    nonisolated func audioPlayerDecodeErrorDidOccur(_ player: AVAudioPlayer, error: (any Error)?) {
        Task { @MainActor in
            self.clearPlaybackReferences(for: player)
        }
    }

#if DEBUG
    // Test hooks for playback lifecycle assertions.
    func _testInjectActiveSound(_ player: AVAudioPlayer) {
        activeSound = player
    }

    func _testActiveSound() -> AVAudioPlayer? {
        activeSound
    }

    func _testInjectPreviewSound(_ player: AVAudioPlayer?) {
        previewSound = player
        isPreviewPlaying = (player != nil)
    }

    func _testPreviewSound() -> AVAudioPlayer? {
        previewSound
    }

    func _testResetPlaybackState() {
        activeSound = nil
        previewSound = nil
        isPreviewPlaying = false
    }

    func _testResetSoundFileURLResolutionCache() {
        resolvedFileURLCache.removeAll()
        testSoundFileURLResolutionSearchCount = 0
    }

    var _testSoundFileURLResolutionSearchCount: Int {
        testSoundFileURLResolutionSearchCount
    }

    func _testResetPreferenceMutationCounts() {
        testPreferenceMutationCounts = .zero
    }

    var _testPreferenceMutationCounts: NotificationSoundPreferenceMutationCounts {
        testPreferenceMutationCounts
    }
#endif

    // MARK: - File Resolution

    /// A player for a stored selection: a built-in sound from the asset catalog, a system sound from its file.
    private func makePlayer(for selectionID: String) -> AVAudioPlayer? {
        let canonicalID = canonicalSoundSelectionID(selectionID)
        if canonicalID == Self.jpTheCatSelectionID {
            guard let asset = NSDataAsset(name: Self.jpTheCatAssetName) else { return nil }
            return try? AVAudioPlayer(data: asset.data)
        }
        guard let url = resolveFileURL(for: canonicalID) else { return nil }
        return try? AVAudioPlayer(contentsOf: url)
    }

    private func resolveFileURL(for canonicalID: String) -> URL? {
        if let cached = resolvedFileURLCache[canonicalID] {
            switch cached {
            case .found(let url):
                return url
            case .missing:
                return nil
            }
        }

        guard case .system(let name) = Self.parseStoredValue(canonicalID) else {
            return nil
        }
        let url = findSoundFile(named: name, in: "/System/Library/Sounds")
        resolvedFileURLCache[canonicalID] = url.map(ResolvedSoundFileURL.found) ?? .missing
        return url
    }

    /// Find a sound file by name (without extension) in a directory.
    private func findSoundFile(named name: String, in directory: String) -> URL? {
#if DEBUG
        testSoundFileURLResolutionSearchCount += 1
#endif
        for ext in Self.audioExtensionPriority {
            let path = "\(directory)/\(name).\(ext)"
            if fileManager.fileExists(atPath: path) {
                return URL(fileURLWithPath: path)
            }
        }
        return nil
    }
}

/// Plays the file `bell-audio-path` names when a pane rings and
/// `bell-features` holds `audio`.
///
/// Ghostty loads that file on the main thread. The path is the user's, so it can
/// name a pipe, a device or a file on a volume that stopped answering, and a
/// read of one would freeze every window. The file is read on its own queue
/// instead, one read at a time: a bell that rings during a read plays nothing.
@MainActor
final class BellAudioPlayer {
    static let shared = BellAudioPlayer()
    /// The largest file that plays: three minutes of CD-quality sound without
    /// compression. A bell holds its file in memory while it plays.
    nonisolated static let maximumBytes: off_t = 32 * 1024 * 1024
    /// The engine passes on up to ten bells a second, so a program that rings
    /// all the time would otherwise add sounds until the first one ends.
    static let maximumPlaying = 8

    private let read: @Sendable (String) -> Data?
    private let sound: (Data) -> NSSound?
    private let queue = DispatchQueue(label: "com.yenchat.yen.bell-audio", qos: .userInitiated)
    private var isReading = false
    /// Sounds that still play; a sound nothing holds may stop early.
    private var playing: [NSSound] = []

    init(
        read: @escaping @Sendable (String) -> Data? = { BellAudioPlayer.soundData(atPath: $0) },
        sound: @escaping (Data) -> NSSound? = { NSSound(data: $0) }
    ) {
        self.read = read
        self.sound = sound
    }

    func play(path: String, volume: Float) {
        playing.removeAll { !$0.isPlaying }
        guard !isReading, playing.count < Self.maximumPlaying else { return }
        isReading = true
        let read = self.read
        queue.async {
            let data = read(path)
            Task { @MainActor in
                self.isReading = false
                self.start(data, volume: volume)
            }
        }
    }

    private func start(_ data: Data?, volume: Float) {
        guard let data, let sound = sound(data) else { return }
        sound.volume = Self.playbackVolume(volume)
        if sound.play() {
            playing.append(sound)
        }
    }

    /// The bytes of a regular file of at most `maximumBytes`, or nil for anything else. `O_NONBLOCK` keeps
    /// the open of a pipe from waiting for a writer, and the read ends at the
    /// file's size, because a device has no end.
    nonisolated static func soundData(atPath path: String) -> Data? {
        let descriptor = open(path, O_RDONLY | O_NONBLOCK | O_CLOEXEC)
        guard descriptor >= 0 else { return nil }
        let file = FileHandle(fileDescriptor: descriptor, closeOnDealloc: true)
        var info = stat()
        guard fstat(descriptor, &info) == 0, info.st_mode & S_IFMT == S_IFREG,
              info.st_size <= maximumBytes else { return nil }
        return try? file.read(upToCount: Int(info.st_size))
    }

    /// `bell-audio-volume` within the range `NSSound` takes; the engine passes
    /// any number through. A value that is no number gets the option's default.
    nonisolated static func playbackVolume(_ configured: Float) -> Float {
        configured.isNaN ? 0.5 : min(max(configured, 0), 1)
    }
}
#endif // os(macOS)
