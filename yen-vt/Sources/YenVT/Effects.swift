// One callback or one recorded off decision per effect option (guide-effects).
// Every callback runs inside ghostty_terminal_vt_write() on the terminal queue,
// so each one copies what it keeps, never writes to the terminal, never
// blocks, and hands UI work to the event sink. The pty write callback is
// registered first; scripts/rebuild/94-vt-effect-decisions.ts reads the `on(`
// and `off(` lines below and fails on an effect with neither.
import Foundation
import GhosttyVt

public enum ColorScheme: Sendable {
    case light
    case dark
}

/// Reply bytes at one address for as long as the context lives, because the
/// library reads a returned GhosttyString after the callback returns.
final class ReplyBytes: @unchecked Sendable {
    private let buffer: UnsafeMutableBufferPointer<UInt8>
    private let count: Int

    init(_ text: String) {
        let bytes = Array(text.utf8)
        count = bytes.count
        buffer = .allocate(capacity: max(count, 1))
        _ = buffer.initialize(from: bytes)
    }

    deinit { buffer.deallocate() }

    var string: GhosttyString { GhosttyString(ptr: UnsafePointer(buffer.baseAddress), len: count) }
}

/// Host-side state the callbacks read. Owned by the terminal, used on its queue.
final class EffectContext: @unchecked Sendable {
    let sink: EventSink
    let writePTY: @Sendable ([UInt8]) -> Void
    /// Nil sends each request to the host.
    let clipboard: PaneClipboard?
    /// The device attributes name write access as feature 52.
    var clipboardWritable = true
    var colorFormat = ConfigurationValues.OSCColorReportFormat.bit16
    /// The reply that the library sends while a request is refused.
    private var refusal: [UInt8]?
    /// A write whose reply, if its protocol has one, comes after the callback.
    private var waiting: ((_ refusal: [UInt8]) -> ClipboardRequest)?
    let identity: Identity
    var colorScheme: ColorScheme
    var geometry: Geometry
    weak var renderer: RenderPipeline?
    var prompts: PromptClicks?
    var passwords: ClipboardPasswords?
    let xtversionReply: ReplyBytes
    var enquiryReply: ReplyBytes
    private(set) var effectsSeen: [String: Int] = [:]

    init(sink: EventSink, writePTY: @escaping @Sendable ([UInt8]) -> Void, clipboard: PaneClipboard?,
         identity: Identity, colorScheme: ColorScheme, geometry: Geometry, enquiry: String) {
        self.sink = sink
        self.writePTY = writePTY
        self.clipboard = clipboard
        self.identity = identity
        self.colorScheme = colorScheme
        self.geometry = geometry
        xtversionReply = ReplyBytes(identity.xtversion)
        enquiryReply = ReplyBytes(enquiry)
    }

    func reply(_ bytes: [UInt8]) {
        if refusal != nil {
            refusal? += bytes
        } else if waiting != nil, bytes.starts(with: "\u{1B}]5522;type=write:status=EPERM".utf8) {
            settle(refusal: bytes)
        } else {
            settle()
            writePTY(bytes)
        }
    }

    /// Nothing more belongs to the waiting write.
    func settle(refusal: [UInt8] = []) {
        guard let request = waiting else { return }
        waiting = nil
        sink.send(.clipboard(request(refusal)))
    }

    /// Refuse in the library's terms and hand the request to the host.
    func ask(_ access: ClipboardRequest.Access, location: Int32, granted: Bool, canRemember: Bool, refuse: () -> Void) {
        refusal = []
        refuse()
        let kind = if case .read = access { ClipboardPasswords.Kind.read } else { ClipboardPasswords.Kind.write }
        let password = canRemember ? passwords?.take(kind) : nil
        let granted = granted || password.map { passwords?.isGranted(kind, $0) == true } == true
        waiting = { refusal in
            ClipboardRequest(access: access, location: location, refusal: refusal, granted: granted, password: password)
        }
        let reply = refusal ?? []
        refusal = nil
        if !reply.isEmpty { settle(refusal: reply) }
    }

    func saw(_ effect: String) {
        if effect != "write_pty" { settle() }
        effectsSeen[effect, default: 0] += 1
    }
}

private func context(_ userdata: UnsafeMutableRawPointer?) -> EffectContext {
    Unmanaged<EffectContext>.fromOpaque(userdata!).takeUnretainedValue()
}

// MARK: Callbacks

private let onWritePty: GhosttyTerminalWritePtyFn = { _, ud, data, len in
    let c = context(ud)
    c.saw("write_pty")
    guard let data, len > 0 else { return }
    let reply = c.colorFormat.rewrite(Array(UnsafeBufferPointer(start: data, count: len)))
    if reply.starts(with: "\u{1B}]l".utf8) { return c.sink.send(.titleReport) }
    if !reply.isEmpty { c.reply(reply) }
}

private let onBell: GhosttyTerminalBellFn = { _, ud in
    let c = context(ud)
    c.saw("bell")
    c.sink.send(.bell)
}

private let onTitleChanged: GhosttyTerminalTitleChangedFn = { t, ud in
    let c = context(ud)
    c.saw("title_changed")
    var s = GhosttyString()
    let title = ghostty_terminal_get(t, GHOSTTY_TERMINAL_DATA_TITLE, &s) == GHOSTTY_SUCCESS ? copyString(s) : ""
    c.sink.send(.title(title))
}

private let onPwdChanged: GhosttyTerminalPwdChangedFn = { t, ud in
    let c = context(ud)
    c.saw("pwd_changed")
    var s = GhosttyString()
    let pwd = ghostty_terminal_get(t, GHOSTTY_TERMINAL_DATA_PWD, &s) == GHOSTTY_SUCCESS ? copyString(s) : ""
    c.sink.send(.workingDirectory(pwd))
}

private let onEnquiry: GhosttyTerminalEnquiryFn = { _, ud in
    let c = context(ud)
    c.saw("enquiry")
    return c.enquiryReply.string
}

private let onXtversion: GhosttyTerminalXtversionFn = { _, ud in
    let c = context(ud)
    c.saw("xtversion")
    return c.xtversionReply.string
}

private let onSize: GhosttyTerminalSizeFn = { _, ud, out in
    let c = context(ud)
    c.saw("size")
    guard let out else { return false }
    out.pointee.rows = c.geometry.rows
    out.pointee.columns = c.geometry.cols
    out.pointee.cell_width = c.geometry.cellWidth
    out.pointee.cell_height = c.geometry.cellHeight
    return true
}

private let onColorScheme: GhosttyTerminalColorSchemeFn = { _, ud, out in
    let c = context(ud)
    c.saw("color_scheme")
    guard let out else { return false }
    out.pointee = c.colorScheme == .dark ? GHOSTTY_COLOR_SCHEME_DARK : GHOSTTY_COLOR_SCHEME_LIGHT
    return true
}

/// The reference's answers (src/termio/stream_handler.zig deviceAttributes):
/// DA1 62;22, plus 52 while clipboard writes are allowed, and DA2 1;10;0.
private let onDeviceAttributes: GhosttyTerminalDeviceAttributesFn = { _, ud, out in
    let c = context(ud)
    c.saw("device_attributes")
    guard let out else { return false }
    let id = c.identity
    var features = id.da1Features
    if c.clipboard?.allowsWrite ?? c.clipboardWritable { features.append(id.da1ClipboardFeature) }
    out.pointee.primary.conformance_level = id.da1Conformance
    withUnsafeMutableBytes(of: &out.pointee.primary.features) { raw in
        let slots = raw.bindMemory(to: UInt16.self)
        for (i, f) in features.prefix(slots.count).enumerated() { slots[i] = f }
    }
    out.pointee.primary.num_features = features.count
    out.pointee.secondary.device_type = id.da2.0
    out.pointee.secondary.firmware_version = id.da2.1
    out.pointee.secondary.rom_cartridge = id.da2.2
    out.pointee.tertiary.unit_id = 0
    return true
}

private func contents(_ list: UnsafePointer<GhosttyClipboardContent>?, _ count: Int) -> [ClipboardContent] {
    guard let list else { return [] }
    return (0..<count).map { ClipboardContent(mime: copyString(list[$0].mime), data: copyBytes(list[$0].data)) }
}

private func answer(_ request: UnsafePointer<GhosttyClipboardWrite>, _ done: Bool) {
    var reply = GhosttyClipboardWriteReply()
    reply.size = MemoryLayout<GhosttyClipboardWriteReply>.size
    reply.result = done ? GHOSTTY_CLIPBOARD_WRITE_RESULT_SUCCESS : GHOSTTY_CLIPBOARD_WRITE_RESULT_DENIED
    reply.remember = false
    request.pointee.reply(request, &reply)
}

private let onClipboardWrite: GhosttyTerminalClipboardWriteFn = { _, ud, request in
    let c = context(ud)
    c.saw("clipboard_write")
    guard let request else { return }
    let items = contents(request.pointee.contents, request.pointee.contents_len)
    let location = Int32(request.pointee.location.rawValue)
    guard let clipboard = c.clipboard else {
        return c.ask(.write(items), location: location, granted: request.pointee.granted,
                     canRemember: request.pointee.can_remember) { answer(request, false) }
    }
    let ok = clipboard.write(location: location, contents: items, granted: request.pointee.granted)
    answer(request, ok)
    if ok { c.sink.send(.clipboardWritten(location: location, mimes: items.map(\.mime))) }
}

/// Nil contents deny the read.
private func answer(_ request: UnsafePointer<GhosttyClipboardRead>, _ contents: [ClipboardContent]?, types: [String] = []) {
    var reply = GhosttyClipboardReadReply()
    reply.size = MemoryLayout<GhosttyClipboardReadReply>.size
    reply.result = contents == nil ? GHOSTTY_CLIPBOARD_READ_RESULT_DENIED : GHOSTTY_CLIPBOARD_READ_RESULT_SUCCESS
    // The reply borrows these bytes only for the duration of the call.
    var keep: [UnsafeMutableBufferPointer<UInt8>] = []
    defer { keep.forEach { $0.deallocate() } }
    func borrow(_ bytes: some Collection<UInt8>) -> GhosttyString {
        let copy = UnsafeMutableBufferPointer<UInt8>.allocate(capacity: max(bytes.count, 1))
        _ = copy.initialize(from: bytes)
        keep.append(copy)
        return GhosttyString(ptr: UnsafePointer(copy.baseAddress), len: bytes.count)
    }
    let items = (contents ?? []).map { GhosttyClipboardContent(mime: borrow($0.mime.utf8), data: borrow($0.data)) }
    let names = types.map { borrow($0.utf8) }
    items.withUnsafeBufferPointer { items in
        names.withUnsafeBufferPointer { names in
            reply.contents = items.baseAddress
            reply.contents_len = items.count
            reply.available = names.baseAddress
            reply.available_len = names.count
            request.pointee.reply(request, &reply)
        }
    }
}

private let onClipboardRead: GhosttyTerminalClipboardReadFn = { _, ud, request in
    let c = context(ud)
    c.saw("clipboard_read")
    guard let request else { return }
    let mimes: [String] = request.pointee.mimes.map { list in
        (0..<request.pointee.mimes_len).map { copyString(list[$0]) }
    } ?? []
    let location = Int32(request.pointee.location.rawValue), list = request.pointee.list
    guard let clipboard = c.clipboard else {
        return c.ask(.read(mimes: mimes, list: list), location: location, granted: request.pointee.granted,
                     canRemember: request.pointee.can_remember) { answer(request, nil) }
    }
    let found = clipboard.read(location: location, mimes: mimes, granted: request.pointee.granted)
    answer(request, found, types: list ? clipboard.types(location: location) : [])
    if found != nil { c.sink.send(.clipboardRead(location: location, mimes: mimes)) }
}

private let onDesktopNotification: GhosttyTerminalDesktopNotificationFn = { _, ud, n in
    let c = context(ud)
    c.saw("desktop_notification")
    c.sink.send(.notification(title: n.map { copyString($0.pointee.title) } ?? "",
                              body: n.map { copyString($0.pointee.body) } ?? ""))
}

private let onProgressReport: GhosttyTerminalProgressReportFn = { _, ud, r in
    let c = context(ud)
    c.saw("progress_report")
    guard let r else { return }
    c.sink.send(.progress(state: Int32(r.pointee.state.rawValue), percent: Int32(r.pointee.progress)))
}

private let onUnknownSequence: GhosttyTerminalUnknownSequenceFn = { _, ud, seq in
    let c = context(ud)
    c.saw("unknown_sequence")
    guard let seq else { return }
    let isOSC = seq.pointee.tag == GHOSTTY_TERMINAL_UNKNOWN_SEQUENCE_OSC
    let content = isOSC ? seq.pointee.value.osc.content : seq.pointee.value.apc.content
    let truncated = isOSC ? seq.pointee.value.osc.truncated : seq.pointee.value.apc.truncated
    c.sink.send(.unknownSequence(tag: Int32(seq.pointee.tag.rawValue), bytes: copyBytes(content), truncated: truncated))
}

/// guide-rendering, Render holds: when a hold begins, capture the frame the
/// program wants left on screen, here, before any later byte is parsed.
private let onRenderHold: GhosttyTerminalRenderHoldFn = { t, ud, held in
    let c = context(ud)
    c.saw("render_hold")
    guard let t else { return }
    c.renderer?.holdChanged(held, terminal: t)
    c.sink.send(.renderHold(held))
}

private let onSemanticPrompt: GhosttyTerminalSemanticPromptFn = { t, ud, e in
    let c = context(ud)
    c.saw("semantic_prompt")
    guard let step = e?.pointee else { return }
    var screen = GHOSTTY_TERMINAL_SCREEN_PRIMARY
    if ghostty_terminal_get(t, GHOSTTY_TERMINAL_DATA_ACTIVE_SCREEN, &screen) == GHOSTTY_SUCCESS,
       screen == GHOSTTY_TERMINAL_SCREEN_PRIMARY { c.prompts?.saw(step.kind) }
    c.sink.send(.semanticPrompt(kind: Int32(step.kind.rawValue), exitCode: step.has_exit_code ? step.exit_code : nil))
}

private let onReset: GhosttyTerminalResetFn = { _, ud in
    let c = context(ud)
    c.saw("reset")
    c.prompts?.reset()
    c.passwords?.reset()
    c.sink.send(.reset)
}

/// A pane does not own its window, so the request goes to the host.
private let onResizeWindow: GhosttyTerminalResizeWindowFn = { _, ud, request in
    let c = context(ud)
    c.saw("resize_window")
    guard let request = request?.pointee, request.tag == GHOSTTY_TERMINAL_RESIZE_WINDOW_GRID else { return }
    c.sink.send(.resizeWindowRequest(columns: request.value.grid.columns, rows: request.value.grid.rows))
}

// MARK: Registration

struct EffectSwitches: Sendable {
    /// False only in the negative control that removes the render-hold callback.
    var renderHold = true
}

private func on<F>(_ t: GhosttyTerminal, _ option: GhosttyTerminalOption, _ fn: F) throws {
    try vt(ghostty_terminal_set(t, option, unsafeBitCast(fn, to: UnsafeRawPointer.self)),
           "terminal_set(\(option.rawValue))")
}

/// An off decision: the option is cleared, so the library ignores the sequence.
private func off(_ t: GhosttyTerminal, _ option: GhosttyTerminalOption) throws {
    try vt(ghostty_terminal_set(t, option, nil), "terminal_set(\(option.rawValue))")
}

/// Register the pty write callback first, then every other effect.
func installEffects(_ t: GhosttyTerminal, context c: EffectContext, switches: EffectSwitches) throws {
    try vt(ghostty_terminal_set(t, GHOSTTY_TERMINAL_OPT_USERDATA, Unmanaged.passUnretained(c).toOpaque()),
           "terminal_set(USERDATA)")
    try on(t, GHOSTTY_TERMINAL_OPT_WRITE_PTY, onWritePty)
    try on(t, GHOSTTY_TERMINAL_OPT_BELL, onBell)
    try on(t, GHOSTTY_TERMINAL_OPT_TITLE_CHANGED, onTitleChanged)
    try on(t, GHOSTTY_TERMINAL_OPT_PWD_CHANGED, onPwdChanged)
    try on(t, GHOSTTY_TERMINAL_OPT_ENQUIRY, onEnquiry)
    try on(t, GHOSTTY_TERMINAL_OPT_SIZE, onSize)
    try on(t, GHOSTTY_TERMINAL_OPT_COLOR_SCHEME, onColorScheme)
    if c.identity.answersQueries {
        try on(t, GHOSTTY_TERMINAL_OPT_XTVERSION, onXtversion)
        try on(t, GHOSTTY_TERMINAL_OPT_DEVICE_ATTRIBUTES, onDeviceAttributes)
        var name = ContiguousArray(c.identity.terminfoName.utf8)
        try name.withUnsafeMutableBufferPointer { buf in
            var s = GhosttyString(ptr: UnsafePointer(buf.baseAddress), len: buf.count)
            try vt(ghostty_terminal_set(t, GHOSTTY_TERMINAL_OPT_TERMINFO_NAME, &s),
                   "terminal_set(TERMINFO_NAME)")
        }
    }
    try on(t, GHOSTTY_TERMINAL_OPT_CLIPBOARD_WRITE, onClipboardWrite)
    try on(t, GHOSTTY_TERMINAL_OPT_CLIPBOARD_READ, onClipboardRead)
    try on(t, GHOSTTY_TERMINAL_OPT_DESKTOP_NOTIFICATION, onDesktopNotification)
    try on(t, GHOSTTY_TERMINAL_OPT_PROGRESS_REPORT, onProgressReport)
    // The reference leaves OSC 7501 unimplemented, and a registered callback
    // would answer `OSC 7501 ; ?`, which the reference ignores.
    try off(t, GHOSTTY_TERMINAL_OPT_PROGRAM_STATUS)
    try on(t, GHOSTTY_TERMINAL_OPT_UNKNOWN_SEQUENCE, onUnknownSequence)
    var unknownMax = 2048
    try vt(ghostty_terminal_set(t, GHOSTTY_TERMINAL_OPT_UNKNOWN_MAX_BYTES, &unknownMax),
           "terminal_set(UNKNOWN_MAX_BYTES)")
    if switches.renderHold {
        try on(t, GHOSTTY_TERMINAL_OPT_RENDER_HOLD, onRenderHold)
    }
    try on(t, GHOSTTY_TERMINAL_OPT_SEMANTIC_PROMPT, onSemanticPrompt)
    try on(t, GHOSTTY_TERMINAL_OPT_RESET, onReset)
    try on(t, GHOSTTY_TERMINAL_OPT_RESIZE_WINDOW, onResizeWindow)
}
