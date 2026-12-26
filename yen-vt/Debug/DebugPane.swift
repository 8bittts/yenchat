import AppKit
import YenVTDebug

private typealias CloseHandler = (Bool, NSNumber?, NSNumber?) -> Void

@MainActor
private final class CloseNotice {
    private var handlers: [CloseHandler] = []
    private var result: (Bool, NSNumber?, NSNumber?)?

    func observe(_ handler: @escaping CloseHandler) {
        if let result { handler(result.0, result.1, result.2) }
        else { handlers.append(handler) }
    }

    func complete(_ status: ProcessExit?) {
        let code = status?.code.map { NSNumber(value: $0) }
        let signal = status?.signal.map { NSNumber(value: $0) }
        result = (status != nil, code, signal)
        let pending = handlers
        handlers.removeAll()
        for handler in pending { handler(status != nil, code, signal) }
    }
}

@MainActor
private final class DebugPane: NSObject, YENVTDebugPaneV1 {
    private let session: PaneLifetime
    private let notice = CloseNotice()
    private let pane: Pane
    private var content: PaneView?

    init(_ configuration: PaneConfiguration) throws {
        (session, pane) = try PaneLifetime.open(configuration) { [notice] status in
            MainActor.assumeIsolated { notice.complete(status) }
        }
        content = PaneView(pane: pane)
        super.init()
    }

    isolated deinit { closePane() }

    var view: NSView? { content }
    var childPID: pid_t { pane.childPID }
    var columns: UInt16 { pane.geometry.cols }
    var rows: UInt16 { pane.geometry.rows }
    var screenText: String? { try? pane.screenText() }
    var processExited: Bool { pane.exitStatus != nil }
    var exitCode: NSNumber? { pane.exitStatus?.code.map { NSNumber(value: $0) } }
    var exitSignal: NSNumber? { pane.exitStatus?.signal.map { NSNumber(value: $0) } }

    func whenClosed(_ handler: @escaping CloseHandler) {
        notice.observe(handler)
    }

    func pasteText(_ text: String) -> Bool {
        guard content != nil, !processExited, !text.isEmpty, !text.utf8.contains(0) else { return false }
        return (try? pane.paste(text)) == .pasted
    }

    func resize(columns: UInt16, rows: UInt16) -> Bool {
        guard let content, !processExited, columns > 0, rows > 0 else { return false }
        let cell = pane.geometry
        let width = UInt32(columns) * cell.cellWidth
        let height = UInt32(rows) * cell.cellHeight
        guard width <= UInt16.max, height <= UInt16.max else { return false }
        do {
            try pane.resize(cols: columns, rows: rows)
            content.setFrameSize(NSSize(width: Int(width), height: Int(height)))
            return true
        } catch {
            return false
        }
    }

    func closePane() {
        guard let content else { return }
        self.content = nil
        content.removeFromSuperview()
        session.requestClose()
    }
}

private func accessible(_ path: String, directory: Bool) -> Bool {
    guard path.hasPrefix("/"), !path.utf8.contains(0) else { return false }
    var info = stat()
    return stat(path, &info) == 0 && info.st_mode & S_IFMT == (directory ? S_IFDIR : S_IFREG)
        && access(path, X_OK) == 0
}

@MainActor
@_cdecl("yen_vt_make_pane_v1")
public func makeDebugPane(_ executable: NSString?, _ arguments: NSArray?, _ environment: NSDictionary?,
                          _ workingDirectory: NSString?, _ resourcesDirectory: NSString?,
                          _ appVersion: NSString?) -> UnsafeMutableRawPointer? {
    guard let path = executable as String?, let args = arguments as? [String],
          let env = environment as? [String: String], let cwd = workingDirectory as String?,
          let resources = resourcesDirectory as String?, let version = appVersion as String?,
          accessible(path, directory: false), accessible(cwd, directory: true),
          accessible(resources, directory: true), !version.isEmpty,
          version.utf8.allSatisfy({ (33...126).contains($0) }) else { return nil }
    let launch = LaunchSpec(executable: path, arguments: args, environment: env, workingDirectory: cwd)
    guard (try? launch.validate()) != nil else { return nil }
    let config = PaneConfiguration(launch: launch, identity: .yen(version: version))
        .withTerminalEnvironment(resourcesDirectory: resources, terminalProgramVersion: version)
    guard let owner = try? DebugPane(config) else { return nil }
    return Unmanaged.passRetained(owner).toOpaque()
}
