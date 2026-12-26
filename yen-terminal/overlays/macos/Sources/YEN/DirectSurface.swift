#if DEBUG && YEN_VT_DEBUG
import AppKit
import CryptoKit
import os
import YenVTDebug

extension YEN {
    @MainActor
    final class DirectSurface: DeveloperPaneSession {
        enum Failure: Swift.Error {
            case invalidPhysicalInput
            case missingResources, launchFailed, invalidView, unavailable, rejected, notRestorable
        }

        static let shutdown = DeveloperPaneShutdown()
        private static let owners = NSHashTable<DirectSurface>.weakObjects()
        static var needsConfirmation: Bool {
            !confirmationIDs.isEmpty
        }
        static var confirmationIDs: Set<UUID> {
            Set(owners.allObjects.compactMap { $0.life.requiresConfirmation ? $0.id : nil })
        }
        static func terminate() {
            for owner in owners.allObjects { owner.close() }
        }

        let id: UUID
        let view: NSView
        let life = DeveloperPaneLifetime()
        private let pane: any YENVTDebugPaneV2
        weak var wrapper: SurfaceView?
        var processExited: Bool { pane.processExited }

        typealias Leaf = DeveloperPhysicalLeaf<DirectSurface>
        static var acceptingLaunches: Bool { shutdown.acceptingLaunches && !shutdown.draining }

        static func preparePhysical() throws -> (font: Data, makeV2: Leaf.FactoryV2) {
            guard acceptingLaunches else { throw Failure.unavailable }
            let bundle = Bundle.main
            guard let root = bundle.resourceURL,
                  let version = bundle.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String,
                  FileManager.default.isReadableFile(atPath: root.appendingPathComponent("terminfo/78/xterm-yen").path)
            else { throw Failure.missingResources }
            let resources = root.appendingPathComponent("yen")
            var image = Dl_info()
            let entry: @convention(c) () -> UnsafePointer<CChar>? = yen_vt_probe
            let probe = unsafeBitCast(entry, to: UnsafeRawPointer.self)
            guard dladdr(probe, &image) != 0, let path = image.dli_fname,
                  let name = String(validatingCString: path), name.hasPrefix("/") else { throw Failure.missingResources }
            let library = URL(fileURLWithPath: name)
            guard library.lastPathComponent == "libYenVT.dylib" else { throw Failure.missingResources }
            let url = library.deletingLastPathComponent().appendingPathComponent("JetBrainsMono-Regular.ttf")
            let info = try url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
            guard info.isRegularFile == true, info.isSymbolicLink == false, info.fileSize == 273_900
            else { throw Failure.invalidPhysicalInput }
            let font = try Data(contentsOf: url)
            let digest = SHA256.hash(data: font).map { String(format: "%02x", $0) }.joined()
            guard digest == "a0bf60ef0f83c5ed4d7a75d45838548b1f6873372dfac88f71804491898d138f"
            else { throw Failure.invalidPhysicalInput }

            let home = NSHomeDirectory()
            let shell = "/bin/zsh", arguments = ["-f", "-i"]
            let baseEnvironment = [
                "HOME": home, "SHELL": shell, "PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "LANG": "en_US.UTF-8"
            ]
            // The leaf already excludes split chrome. The fixture adds no local padding.
            let insets = NSEdgeInsets(), points = 16.0
            let make: Leaf.FactoryV2 = { callerUUID, fit, data, needsLayout in
                needsLayout = 0
                guard data == font, fit.backingScale == 1 || fit.backingScale == 2 else { return nil }
                var environment = baseEnvironment
                environment[SurfaceConfiguration.surfaceRouteEnvironmentKey] = callerUUID.uuidString
                do {
                    return try shutdown.launch {
                        try font.withUnsafeBytes { (bytes: UnsafeRawBufferPointer) -> DirectSurface? in
                            guard let base = bytes.bindMemory(to: UInt8.self).baseAddress else { return nil }
                            var request = YENVTPhysicalLaunchV2(
                                widthPoints: fit.widthPoints, heightPoints: fit.heightPoints,
                                topPoints: insets.top, leftPoints: insets.left,
                                bottomPoints: insets.bottom, rightPoints: insets.right,
                                fontPoints: points, backingScale: fit.backingScale, fontBytes: base, fontLength: bytes.count)
                            guard let pane = yen_vt_make_pane_v2(shell, arguments, environment, home,
                                                               resources.path, version, &request, &needsLayout)
                            else { return nil }
                            return try DirectSurface(id: callerUUID, pane: pane, valid: needsLayout == 0)
                        }
                    }
                } catch {
                    needsLayout = 0
                    return nil
                }
            }
            return (font, make)
        }

        private init(id: UUID, pane: any YENVTDebugPaneV2, valid: Bool) throws {
            self.id = id
            self.pane = pane
            Self.shutdown.track(id)
            guard valid, Self.acceptingLaunches, let view = pane.view,
                  view.superview == nil, view.acceptsFirstResponder else {
                pane.whenClosed { [id] ok, _, _ in
                    DirectSurface.shutdown.finished(id, success: ok)
                    if !ok { YEN.logger.error("Invalid developer pane failed to close") }
                }
                pane.closePane()
                throw Failure.invalidView
            }
            self.view = view
            pane.manageFocus {
                YEN.logger.error("Direct VT focus or view event failed")
            }
            Self.owners.add(self)
            pane.whenClosed { [weak self, life, id] success, _, _ in
                guard life.finish(success: success) else { return }
                DirectSurface.shutdown.finished(id, success: success)
                if !success { YEN.logger.error("Developer pane teardown failed") }
                self?.updateTitle()
            }
        }

        func updateTitle() {
            switch life.result {
            case nil: wrapper?.setTitle("Direct VT")
            case true?: wrapper?.setTitle("Direct VT (exited)")
            case false?: wrapper?.setTitle("Direct VT (close failed)")
            }
        }

        func updateFocus(_ active: Bool) {
            guard life.acceptsInput(exited: pane.processExited) else { return }
            pane.updateFocus(active)
        }

        func inputText(_ text: String) throws {
            guard life.acceptsInput(exited: pane.processExited), pane.view === view else {
                throw Failure.unavailable
            }
            guard pane.pasteText(text) else { throw Failure.rejected }
        }

        func close() {
            if life.beginClose() { pane.closePane() }
        }

        isolated deinit { close() }
    }
}
#endif
