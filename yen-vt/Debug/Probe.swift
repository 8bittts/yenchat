import Foundation
import GhosttyVt

@_cdecl("yen_vt_probe")
public func probe() -> UnsafePointer<CChar>? {
    do {
        try VTLibrary.bootstrap()
        let terminal = try TerminalCore(
            geometry: Geometry(cols: 80, rows: 24, cellWidth: 8, cellHeight: 16),
            scrollback: .reference, label: "startup")
        terminal.write(Array("YEN-FAIL\rYEN-PASS".utf8))
        guard try terminal.text().trimmingCharacters(in: .whitespacesAndNewlines) == "YEN-PASS" else { return nil }
        return ghostty_version()
    } catch {
        return nil
    }
}
