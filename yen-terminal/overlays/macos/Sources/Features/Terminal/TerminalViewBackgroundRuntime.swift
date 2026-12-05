import AppKit
import SwiftUI
import YENKit

/// What one `.yenConfigDidChange` notification means for the whole-window wallpaper of a window.
enum WholeWindowBackgroundConfigChange: Equatable {
    case ignore
    /// The app config changed: build the runtime config again and apply it to every surface.
    case syncWindow
    /// One surface lost the override: apply the runtime config to that surface again.
    case reapplyOverride

    enum Scope: Equatable {
        case app
        case surface(inWindow: Bool)
    }

    /// The two values the override sets to zero, as a surface now has them.
    struct SurfaceBackground: Equatable {
        let backgroundOpacity: Double
        let backgroundImageOpacity: Double

        var carriesOverride: Bool {
            backgroundOpacity == 0 && backgroundImageOpacity == 0
        }
    }

    static func action(
        scope: Scope,
        overrideActive: Bool,
        applied: SurfaceBackground?
    ) -> WholeWindowBackgroundConfigChange {
        switch scope {
        case .app:
            return .syncWindow
        case .surface(let inWindow):
            // The core reloads one surface from the app config when its color scheme
            // changes, and that replaces the override. A surface that still carries the
            // override is the answer to our own update.
            guard inWindow, overrideActive, let applied, !applied.carriesOverride else {
                return .ignore
            }
            return .reapplyOverride
        }
    }
}

extension YEN.Config {
    var backgroundImageOpacity: Double {
        guard let config = self.config else { return 1 }
        var v: Float = 1
        let key = "background-image-opacity"
        _ = yen_config_get(config, &v, key, UInt(key.lengthOfBytes(using: .utf8)))
        return Double(v)
    }
}

extension TerminalView {
    func handleWholeWindowBackgroundConfigChange(_ notification: Notification) {
        let config = notification.userInfo?[Notification.Name.YENConfigChangeKey] as? YEN.Config
        let scope: WholeWindowBackgroundConfigChange.Scope
        var changedSurface: YEN.SurfaceView?
        if notification.object == nil {
            scope = .app
        } else {
            changedSurface = notification.object as? YEN.SurfaceView
            var inWindow = false
            if let changedSurface {
                for surfaceView in viewModel.surfaceTree where surfaceView === changedSurface {
                    inWindow = true
                }
            }
            scope = .surface(inWindow: inWindow)
        }

        let applied = config.map {
            WholeWindowBackgroundConfigChange.SurfaceBackground(
                backgroundOpacity: $0.backgroundOpacity,
                backgroundImageOpacity: $0.backgroundImageOpacity
            )
        }
        switch WholeWindowBackgroundConfigChange.action(
            scope: scope,
            overrideActive: wholeWindowBackgroundRuntimeActive && shouldRenderWholeWindowBackgroundImage,
            applied: applied
        ) {
        case .ignore:
            return
        case .syncWindow:
            // Ghostty posts this config before replacing yen.config.
            syncWholeWindowBackgroundRuntime(sourceConfig: config)
        case .reapplyOverride:
            guard let changedSurface else { return }
            applySurfaceBackgroundRuntime(
                useWholeWindowOverride: true,
                sourceConfig: yen.config,
                only: changedSurface
            )
        }
    }

    func syncWholeWindowBackgroundRuntime(sourceConfig: YEN.Config? = nil) {
        guard !viewModel.surfaceTree.isEmpty else {
            if wholeWindowBackgroundRuntimeActive {
                settingsController.removeWholeWindowBackgroundRuntimeConfigIfPresent()
                wholeWindowBackgroundRuntimeActive = false
            }
            return
        }

        let sourceConfig = sourceConfig ?? yen.config
        if shouldRenderWholeWindowBackgroundImage {
            applyWholeWindowBackgroundRuntime(sourceConfig: sourceConfig)
        } else if wholeWindowBackgroundRuntimeActive {
            restoreWholeWindowBackgroundRuntime(sourceConfig: sourceConfig)
        } else {
            settingsController.removeWholeWindowBackgroundRuntimeConfigIfPresent()
        }
    }

    private func applyWholeWindowBackgroundRuntime(sourceConfig: YEN.Config) {
        applySurfaceBackgroundRuntime(useWholeWindowOverride: true, sourceConfig: sourceConfig)
    }

    /// `only` limits the update to one surface of this window; every surface gets it otherwise.
    private func applySurfaceBackgroundRuntime(
        useWholeWindowOverride: Bool,
        sourceConfig: YEN.Config,
        only target: YEN.SurfaceView? = nil
    ) {
        do {
            let runtimeConfigPath = settingsController.wholeWindowBackgroundRuntimeConfigPath
            let runtimeConfig = try TerminalBackgroundRuntimeConfigCache.shared.resolve(
                sourceConfig: sourceConfig, snapshot: settingsSnapshot, runtimePath: runtimeConfigPath,
                useWholeWindowOverride: useWholeWindowOverride
            ) {
                try settingsController.writeSurfaceBackgroundRuntimeConfig(
                    useWholeWindowOverride: useWholeWindowOverride
                )
                let runtimeConfig = YEN.Config(at: runtimeConfigPath)
                return runtimeConfig
            }
            guard runtimeConfig.loaded, let config = runtimeConfig.config else {
                YEN.logger.warning(
                    "whole-window background: runtime config failed to load path=\(runtimeConfigPath)"
                )
                if useWholeWindowOverride {
                    restoreWholeWindowBackgroundRuntime(sourceConfig: sourceConfig)
                } else {
                    reloadSurfaceConfigsFromCurrentAppConfig()
                    settingsController.removeWholeWindowBackgroundRuntimeConfigIfPresent()
                    wholeWindowBackgroundRuntimeActive = false
                }
                return
            }

            if target != nil {
                // The surface answers this update with another change notification. Unless the
                // runtime config really zeroes both values, that answer would ask for the
                // override again without end.
                let runtimeBackground = WholeWindowBackgroundConfigChange.SurfaceBackground(
                    backgroundOpacity: runtimeConfig.backgroundOpacity,
                    backgroundImageOpacity: runtimeConfig.backgroundImageOpacity
                )
                guard runtimeBackground.carriesOverride else { return }
            }

            for surfaceView in viewModel.surfaceTree {
                if let target, surfaceView !== target { continue }
                guard let surface = surfaceView.surface else { continue }
                yen_surface_update_config(surface, config)
            }

            wholeWindowBackgroundRuntimeActive = useWholeWindowOverride
            if !useWholeWindowOverride {
                settingsController.removeWholeWindowBackgroundRuntimeConfigIfPresent()
            }
        } catch {
            YEN.logger.warning(
                "whole-window background: runtime config write failed error=\(error.localizedDescription)"
            )
            if useWholeWindowOverride {
                restoreWholeWindowBackgroundRuntime(sourceConfig: sourceConfig)
            } else {
                reloadSurfaceConfigsFromCurrentAppConfig()
                settingsController.removeWholeWindowBackgroundRuntimeConfigIfPresent()
                wholeWindowBackgroundRuntimeActive = false
            }
        }
    }

    private func restoreWholeWindowBackgroundRuntime(sourceConfig: YEN.Config) {
        if !settingsSnapshot.backgroundImagePath.isEmpty {
            applySurfaceBackgroundRuntime(useWholeWindowOverride: false, sourceConfig: sourceConfig)
            return
        }
        reloadSurfaceConfigsFromCurrentAppConfig()
        settingsController.removeWholeWindowBackgroundRuntimeConfigIfPresent()
        wholeWindowBackgroundRuntimeActive = false
    }

    private func reloadSurfaceConfigsFromCurrentAppConfig() {
        for surfaceView in viewModel.surfaceTree {
            guard let surface = surfaceView.surface else { continue }
            yen.reloadConfig(surface: surface, soft: true)
        }
    }
}
