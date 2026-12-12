#if os(macOS)
import AppKit

/// Handler for the `click hyperlink cell` AppleScript command in `YEN.sdef`.
///
/// Maps a terminal grid cell to engine mouse coordinates (same space as
/// `send mouse position`), then delivers press and release so link hit testing
/// matches a real cmd-click.
@MainActor
@objc(YENScriptTerminalLinkClickCommand)
final class ScriptTerminalLinkClickCommand: NSScriptCommand {
    override func performDefaultImplementation() -> Any? {
        guard NSApp.validateScript(command: self) else { return nil }

        guard let terminal = evaluatedArguments?["terminal"] as? ScriptTerminal else {
            scriptErrorNumber = errAEParamMissed
            scriptErrorString = "Missing terminal target."
            return nil
        }

        guard let surfaceView = terminal.surfaceView else {
            scriptErrorNumber = errAEEventFailed
            scriptErrorString = "Terminal surface is no longer available."
            return nil
        }

        guard let surface = surfaceView.surfaceModel else {
            scriptErrorNumber = errAEEventFailed
            scriptErrorString = "Terminal surface model is not available."
            return nil
        }

        guard let row = evaluatedArguments?["row"] as? Int else {
            scriptErrorNumber = errAEParamMissed
            scriptErrorString = "Missing row."
            return nil
        }

        guard let column = evaluatedArguments?["column"] as? Int else {
            scriptErrorNumber = errAEParamMissed
            scriptErrorString = "Missing column."
            return nil
        }

        guard row >= 0, column >= 0 else {
            scriptErrorNumber = errAEParamMissed
            scriptErrorString = "Row and column must be zero or greater."
            return nil
        }

        guard let metrics = surfaceView.surfaceSize else {
            scriptErrorNumber = errAEEventFailed
            scriptErrorString = "Terminal grid metrics are not ready."
            return nil
        }
        guard metrics.columns > 0, metrics.rows > 0,
            row < Int(metrics.rows), column < Int(metrics.columns) else {
            scriptErrorNumber = errAEEventFailed
            scriptErrorString = "Terminal grid metrics are not ready."
            return nil
        }

        let mods: YEN.Input.Mods
        if let modsString = evaluatedArguments?["modifiers"] as? String {
            guard let parsed = YEN.Input.Mods(scriptModifiers: modsString) else {
                scriptErrorNumber = errAECoercionFail
                scriptErrorString = "Unknown modifier in: \(modsString)"
                return nil
            }
            mods = parsed
        } else {
            mods = []
        }

        let frame = surfaceView.frame
        guard frame.width > 0, frame.height > 0 else {
            scriptErrorNumber = errAEEventFailed
            scriptErrorString = "Terminal view has no size."
            return nil
        }

        guard let window = surfaceView.window else {
            scriptErrorNumber = errAEEventFailed
            scriptErrorString = "Terminal surface has no window."
            return nil
        }

        let cols = CGFloat(metrics.columns)
        let rows = CGFloat(metrics.rows)
        let engineX = (CGFloat(column) + 0.5) / cols * frame.width
        let engineY = (CGFloat(row) + 0.5) / rows * frame.height

        window.makeKeyAndOrderFront(nil)
        YEN.moveFocus(to: surfaceView)

        let posEvent = YEN.Input.MousePosEvent(x: engineX, y: engineY, mods: mods)
        surface.sendMousePos(posEvent)
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.08))

        let press = YEN.Input.MouseButtonEvent(
            action: .press,
            button: .left,
            mods: mods
        )
        surface.sendMouseButton(press)
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.04))

        let release = YEN.Input.MouseButtonEvent(
            action: .release,
            button: .left,
            mods: mods
        )
        surface.sendMouseButton(release)
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.06))

        return nil
    }
}
#endif