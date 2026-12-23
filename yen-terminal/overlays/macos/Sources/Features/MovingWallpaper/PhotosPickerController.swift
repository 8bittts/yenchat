import AppKit
import PhotosUI

/// Uses Apple's PHPickerViewController to let users select a video from their Photos library.
/// No authorization required — PHPicker runs out-of-process with full Photos access.
@MainActor
final class PhotosPickerController: NSObject {

    private var panel: NSPanel?
    private var continuation: CheckedContinuation<NSItemProvider?, Never>?

    /// Show the Photos picker until the user picks a video. Returns nil if canceled.
    func run() async -> NSItemProvider? {
        var config = PHPickerConfiguration(photoLibrary: .shared())
        config.filter = .videos
        config.selectionLimit = 1
        config.preferredAssetRepresentationMode = .current

        let pickerVC = PHPickerViewController(configuration: config)
        pickerVC.delegate = self

        let window = NSPanel(
            contentRect: NSRect(x: 0, y: 0, width: 900, height: 640),
            styleMask: [.titled, .closable, .resizable],
            backing: .buffered,
            defer: false
        )
        window.title = "Choose a Video from Photos"
        window.minSize = NSSize(width: 600, height: 400)
        window.center()
        window.isReleasedWhenClosed = false
        // NSPanel defaults hidesOnDeactivate = true, which would remove the picker
        // from screen the moment the app deactivates (e.g. the user Cmd-Tabs away).
        // Keep it visible until the user actually picks or cancels.
        window.hidesOnDeactivate = false
        window.level = .floating
        window.delegate = self
        window.contentViewController = pickerVC
        self.panel = window

        return await withCheckedContinuation { cont in
            self.continuation = cont
            window.makeKeyAndOrderFront(nil)
            window.orderFrontRegardless()
        }
    }

    /// Resolve the pending `run()` once. Closing the panel lands in
    /// `windowWillClose`, which calls back in with nothing left to resume.
    func cancel() { finish(with: nil) }

    private func finish(with pick: NSItemProvider?) {
        guard let continuation else { return }
        self.continuation = nil
        panel?.close()
        continuation.resume(returning: pick)
    }
}

// MARK: - NSWindowDelegate

extension PhotosPickerController: NSWindowDelegate {
    /// The user closed the panel without picking.
    nonisolated func windowWillClose(_ notification: Notification) {
        MainActor.assumeIsolated {
            finish(with: nil)
        }
    }
}

// MARK: - PHPickerViewControllerDelegate

extension PhotosPickerController: PHPickerViewControllerDelegate {
    nonisolated func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
        let pick = results.first?.itemProvider
        Task { @MainActor in self.finish(with: pick) }
    }
}
