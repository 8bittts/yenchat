// The host's answers to the library's effects (guide-effects). Every callback
// runs inside ghostty_terminal_vt_write(), so each one only records, copies
// borrowed data and writes to the PTY; none writes to the terminal.
import Foundation
import GhosttyVt

private func pane(_ userdata: UnsafeMutableRawPointer?) -> Pane {
    Unmanaged<Pane>.fromOpaque(userdata!).takeUnretainedValue()
}

private let onWritePty: GhosttyTerminalWritePtyFn = { _, ud, data, len in
    let p = pane(ud)
    let bytes = UnsafeRawBufferPointer(start: data, count: len)
    p.record("write_pty", bytes.map { String(format: "%02x", $0) }.joined())
    p.writePTY(bytes)
}

private let onBell: GhosttyTerminalBellFn = { _, ud in pane(ud).record("bell") }

private let onTitle: GhosttyTerminalTitleChangedFn = { t, ud in
    var s = GhosttyString()
    _ = ghostty_terminal_get(t, GHOSTTY_TERMINAL_DATA_TITLE, &s)
    pane(ud).record("title_changed", copyString(s))
}

private let onPwd: GhosttyTerminalPwdChangedFn = { t, ud in
    var s = GhosttyString()
    _ = ghostty_terminal_get(t, GHOSTTY_TERMINAL_DATA_PWD, &s)
    pane(ud).record("pwd_changed", copyString(s))
}

private let enquiryAnswer: StaticString = "pane-enq"
private let xtversionAnswer: StaticString = "pane 0"

private let onEnquiry: GhosttyTerminalEnquiryFn = { _, ud in
    pane(ud).record("enquiry")
    return GhosttyString(ptr: enquiryAnswer.utf8Start, len: enquiryAnswer.utf8CodeUnitCount)
}

private let onXtversion: GhosttyTerminalXtversionFn = { _, ud in
    pane(ud).record("xtversion")
    return GhosttyString(ptr: xtversionAnswer.utf8Start, len: xtversionAnswer.utf8CodeUnitCount)
}

private let onSize: GhosttyTerminalSizeFn = { _, ud, out in
    let p = pane(ud)
    p.record("size", "\(p.cols)x\(p.rows)")
    out!.pointee.rows = p.rows
    out!.pointee.columns = p.cols
    out!.pointee.cell_width = p.cellWidth
    out!.pointee.cell_height = p.cellHeight
    return true
}

private let onColorScheme: GhosttyTerminalColorSchemeFn = { _, ud, out in
    pane(ud).record("color_scheme", "dark")
    out!.pointee = GHOSTTY_COLOR_SCHEME_DARK
    return true
}

/// false answers with the library's default attributes (terminal.h).
private let onDeviceAttributes: GhosttyTerminalDeviceAttributesFn = { _, ud, _ in
    pane(ud).record("device_attributes", "library default")
    return false
}

/// The pane never touches the system pasteboard: it denies every write.
private let onClipboardWrite: GhosttyTerminalClipboardWriteFn = { _, ud, write in
    guard let write else { return }
    pane(ud).record("clipboard_write", "contents=\(write.pointee.contents_len) denied")
    var reply = GhosttyClipboardWriteReply()
    reply.size = MemoryLayout<GhosttyClipboardWriteReply>.size
    reply.result = GHOSTTY_CLIPBOARD_WRITE_RESULT_DENIED
    write.pointee.reply(write, &reply)
}

/// And denies every read.
private let onClipboardRead: GhosttyTerminalClipboardReadFn = { _, ud, read in
    guard let read else { return }
    pane(ud).record("clipboard_read", "mimes=\(read.pointee.mimes_len) denied")
    var reply = GhosttyClipboardReadReply()
    reply.size = MemoryLayout<GhosttyClipboardReadReply>.size
    reply.result = GHOSTTY_CLIPBOARD_READ_RESULT_DENIED
    read.pointee.reply(read, &reply)
}

private let onNotification: GhosttyTerminalDesktopNotificationFn = { _, ud, n in
    let title = n.map { copyString($0.pointee.title) } ?? ""
    let body = n.map { copyString($0.pointee.body) } ?? ""
    pane(ud).record("desktop_notification", "\(title)|\(body)")
}

private let onProgress: GhosttyTerminalProgressReportFn = { _, ud, r in
    let detail = r.map { "state=\($0.pointee.state.rawValue) progress=\($0.pointee.progress)" } ?? ""
    pane(ud).record("progress_report", detail)
}

private let onProgramStatus: GhosttyTerminalProgramStatusFn = { _, ud, _ in
    pane(ud).record("program_status")
}

private let onUnknown: GhosttyTerminalUnknownSequenceFn = { _, ud, seq in
    pane(ud).record("unknown_sequence", seq.map { "tag=\($0.pointee.tag.rawValue)" } ?? "")
}

/// guide-rendering, Render holds: the frame is captured in the renderer, which
/// checks `renderHeld` before each update.
private let onRenderHold: GhosttyTerminalRenderHoldFn = { _, ud, held in
    let p = pane(ud)
    p.renderHeld = held
    p.record("render_hold", held ? "begin" : "end")
}

private let onSemanticPrompt: GhosttyTerminalSemanticPromptFn = { _, ud, e in
    pane(ud).record("semantic_prompt", e.map { "kind=\($0.pointee.kind.rawValue)" } ?? "")
}

private let onReset: GhosttyTerminalResetFn = { _, ud in pane(ud).record("reset") }

/// A pane does not own its window size, so it records the request and ignores it.
private let onResizeWindow: GhosttyTerminalResizeWindowFn = { _, ud, r in
    pane(ud).record("resize_window", r.map { "tag=\($0.pointee.tag.rawValue)" } ?? "")
}

private func setFn<F>(_ t: GhosttyTerminal, _ option: GhosttyTerminalOption, _ fn: F) throws {
    let raw = unsafeBitCast(fn, to: UnsafeRawPointer.self)
    try check(ghostty_terminal_set(t, option, raw), "set effect \(option.rawValue)")
}

/// Register all 19 effects the guide lists, with the pane as userdata.
func installEffects(terminal t: GhosttyTerminal, pane p: Pane) throws {
    try check(ghostty_terminal_set(t, GHOSTTY_TERMINAL_OPT_USERDATA, Unmanaged.passUnretained(p).toOpaque()),
              "userdata")
    try setFn(t, GHOSTTY_TERMINAL_OPT_WRITE_PTY, onWritePty)
    try setFn(t, GHOSTTY_TERMINAL_OPT_BELL, onBell)
    try setFn(t, GHOSTTY_TERMINAL_OPT_TITLE_CHANGED, onTitle)
    try setFn(t, GHOSTTY_TERMINAL_OPT_PWD_CHANGED, onPwd)
    try setFn(t, GHOSTTY_TERMINAL_OPT_ENQUIRY, onEnquiry)
    try setFn(t, GHOSTTY_TERMINAL_OPT_XTVERSION, onXtversion)
    try setFn(t, GHOSTTY_TERMINAL_OPT_SIZE, onSize)
    try setFn(t, GHOSTTY_TERMINAL_OPT_COLOR_SCHEME, onColorScheme)
    try setFn(t, GHOSTTY_TERMINAL_OPT_DEVICE_ATTRIBUTES, onDeviceAttributes)
    try setFn(t, GHOSTTY_TERMINAL_OPT_CLIPBOARD_WRITE, onClipboardWrite)
    try setFn(t, GHOSTTY_TERMINAL_OPT_CLIPBOARD_READ, onClipboardRead)
    try setFn(t, GHOSTTY_TERMINAL_OPT_DESKTOP_NOTIFICATION, onNotification)
    try setFn(t, GHOSTTY_TERMINAL_OPT_PROGRESS_REPORT, onProgress)
    try setFn(t, GHOSTTY_TERMINAL_OPT_PROGRAM_STATUS, onProgramStatus)
    try setFn(t, GHOSTTY_TERMINAL_OPT_UNKNOWN_SEQUENCE, onUnknown)
    // Zero, the default, turns unknown-sequence reporting off (terminal.h).
    var unknownMax = 1024
    try check(ghostty_terminal_set(t, GHOSTTY_TERMINAL_OPT_UNKNOWN_MAX_BYTES, &unknownMax), "unknown max bytes")
    try setFn(t, GHOSTTY_TERMINAL_OPT_RENDER_HOLD, onRenderHold)
    try setFn(t, GHOSTTY_TERMINAL_OPT_SEMANTIC_PROMPT, onSemanticPrompt)
    try setFn(t, GHOSTTY_TERMINAL_OPT_RESET, onReset)
    try setFn(t, GHOSTTY_TERMINAL_OPT_RESIZE_WINDOW, onResizeWindow)
}
