import AppKit
import ImageIO
import SwiftUI
import YENKit
import os

/// The whole-window wallpaper as `TerminalView` mounts it: one image behind the split tree
/// that also backs the titlebar, because the surfaces above it are fully transparent.
struct WholeWindowBackgroundLayer: View {
    let imagePath: String
    let backgroundColor: Color
    let backgroundOpacity: Double

    @State private var window: NSWindow?
    @State private var frameInWindow: CGRect = .zero

    var body: some View {
        WholeWindowBackgroundView(
            imagePath: imagePath,
            backgroundColor: backgroundColor,
            backgroundOpacity: backgroundOpacity
        )
        .background(WindowReferenceReader(window: $window, frameInWindow: $frameInWindow))
        // A window with a full-size content view reaches the titlebar through the safe area.
        .ignoresSafeArea(.container, edges: .top)
    }
}

#if DEBUG
struct WholeWindowBackgroundLayerMetrics: Equatable {
    /// Height of the window frame above its content view.
    let titlebarHeight: CGFloat
    /// Distance from the top of the wallpaper to the top of the window frame.
    let backgroundTopGap: CGFloat
}

@MainActor
enum WholeWindowBackgroundLayerTesting {
    /// Hosts the layer as the content of a window with `styleMask` and measures it once layout settles.
    static func metrics(styleMask: NSWindow.StyleMask) async -> WholeWindowBackgroundLayerMetrics? {
        let window = NSWindow(
            contentRect: CGRect(x: 0, y: 0, width: 320, height: 240),
            styleMask: styleMask,
            backing: .buffered,
            defer: false
        )
        let hostingView = NSHostingView(rootView: WholeWindowBackgroundLayer(
            imagePath: "",
            backgroundColor: .black,
            backgroundOpacity: 1
        ))
        window.contentView = hostingView
        defer {
            window.contentView = nil
            window.orderOut(nil)
        }

        var metrics: WholeWindowBackgroundLayerMetrics?
        for _ in 0..<50 {
            hostingView.layoutSubtreeIfNeeded()
            if let reader = firstReader(in: hostingView) {
                let contentTop = hostingView.convert(hostingView.bounds, to: nil).maxY
                let backgroundTop = reader.convert(reader.bounds, to: nil).maxY
                let measured = WholeWindowBackgroundLayerMetrics(
                    titlebarHeight: window.frame.height - contentTop,
                    backgroundTopGap: window.frame.height - backgroundTop
                )
                metrics = measured
                if abs(measured.backgroundTopGap) < 0.5 { break }
            }
            try? await Task.sleep(for: .milliseconds(20))
        }
        return metrics
    }

    private static func firstReader(in view: NSView) -> WindowReaderView? {
        if let reader = view as? WindowReaderView { return reader }
        for subview in view.subviews {
            if let reader = firstReader(in: subview) { return reader }
        }
        return nil
    }
}
#endif

struct WholeWindowBackgroundView: View {
    let imagePath: String
    let backgroundColor: Color
    let backgroundOpacity: Double

    @State private var image: NSImage?
    @State private var retryTask: Task<Void, Never>?
    @State private var loadTask: Task<Void, Never>?

    var body: some View {
        GeometryReader { geometry in
            ZStack {
                Rectangle()
                    .fill(backgroundColor)

                if let image {
                    Image(nsImage: image)
                        .resizable()
                        .scaledToFill()
                        .frame(width: geometry.size.width, height: geometry.size.height)
                }
            }
            .opacity(backgroundOpacity)
            .frame(width: geometry.size.width, height: geometry.size.height)
            .clipped()
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
        .onAppear { loadImage() }
        .onChange(of: imagePath) {
            // Path changed — always load the new image.
            loadImage()
        }
        .onDisappear {
            loadTask?.cancel()
            loadTask = nil
            retryTask?.cancel()
            retryTask = nil
        }
    }

    private func loadImage() {
        loadTask?.cancel()
        loadTask = nil
        retryTask?.cancel()
        retryTask = nil

        let normalizedPath = TerminalBackgroundImageStore.normalizedConfigPath(imagePath)
        guard !normalizedPath.isEmpty else {
            image = nil
            return
        }

        let pathSnapshot = normalizedPath
        loadTask = Task { @MainActor in
            let fileURL = URL(fileURLWithPath: pathSnapshot)
            if let loaded = await TerminalBackgroundImageLoader.shared.image(at: fileURL) {
                guard !Task.isCancelled, imagePathMatches(pathSnapshot) else { return }
                image = loaded
                return
            }

            guard FileManager.default.isUbiquitousItem(at: fileURL) ||
                  FileManager.default.fileExists(atPath: pathSnapshot) else {
                image = nil
                return
            }

            try? FileManager.default.startDownloadingUbiquitousItem(at: fileURL)
            scheduleUbiquitousRetry(pathSnapshot: pathSnapshot)
        }
    }

    @MainActor
    private func scheduleUbiquitousRetry(pathSnapshot: String) {
        retryTask = Task { @MainActor in
            for seconds: UInt64 in [1, 2, 4, 8] {
                guard !Task.isCancelled else { return }
                try? await Task.sleep(nanoseconds: seconds * 1_000_000_000)
                guard !Task.isCancelled else { return }
                let retryURL = URL(fileURLWithPath: pathSnapshot)
                if let loaded = await TerminalBackgroundImageLoader.shared.image(at: retryURL) {
                    guard !Task.isCancelled, imagePathMatches(pathSnapshot) else { return }
                    image = loaded
                    return
                }
            }
        }
    }

    @MainActor
    private func imagePathMatches(_ path: String) -> Bool {
        TerminalBackgroundImageStore.normalizedConfigPath(imagePath) == path
    }
}
