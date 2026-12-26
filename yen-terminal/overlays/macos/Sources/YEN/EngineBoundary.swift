import AppKit
import YENKit
#if DEBUG && YEN_VT_DEBUG
import YenVTDebug
#endif

extension YEN {
    static func initialize(count: Int, arguments: UnsafeMutablePointer<UnsafeMutablePointer<CChar>?>) -> Bool {
        yen_init(UInt(count), arguments) == YEN_SUCCESS
    }

    static func runCLIAction() {
        yen_cli_try_action()
    }

    #if DEBUG && YEN_VT_DEBUG
    static func verifyVTStartup() {
        guard let version = yen_vt_probe() else { fatalError("VT startup check failed") }
        NSLog("YEN VT startup passed %@", String(cString: version))
    }
    #endif

    static var usesRuntimeChecks: Bool {
        info.mode == YEN_BUILD_MODE_DEBUG || info.mode == YEN_BUILD_MODE_RELEASE_SAFE
    }

    struct PaneFactory {
        fileprivate let app: yen_app_t

        @MainActor func make(_ config: SurfaceConfiguration?, uuid: UUID? = nil) -> SurfaceView {
            SurfaceView(app, baseConfig: config, uuid: uuid)
        }

        #if DEBUG && YEN_VT_DEBUG
        @MainActor func makeDeveloperSplit() throws -> SurfaceView {
            let plan = try DirectSurface.preparePhysical()
            guard !plan.font.isEmpty else { throw DirectSurface.Failure.missingResources }
            return SurfaceView(physicalFont: plan.font, makeV2: plan.makeV2)
        }
        #endif
    }
}

extension YEN.App {
    var paneFactory: YEN.PaneFactory? { app.map { YEN.PaneFactory(app: $0) } }

    var hasGlobalKeybinds: Bool {
        guard let app else { return false }
        return yen_app_has_global_keybinds(app)
    }

    func handleKeyPress(_ event: NSEvent, bindingsOnly: Bool) -> Bool {
        guard let app else { return false }
        var key = event.yenKeyEvent(YEN_ACTION_PRESS)
        guard bindingsOnly else { return yen_app_key(app, key) }
        guard let config = config.config else { return false }
        return (event.characters ?? "").withCString { text in
            key.text = text
            return yen_config_key_is_binding(config, key) && yen_app_key(app, key)
        }
    }

    func setDarkMode(_ dark: Bool) {
        guard let app else { return }
        yen_app_set_color_scheme(app, dark ? YEN_COLOR_SCHEME_DARK : YEN_COLOR_SCHEME_LIGHT)
    }

    @MainActor func blurBackground(of window: NSWindow) {
        guard let app else { return }
        yen_set_window_background_blur(app, Unmanaged.passUnretained(window).toOpaque())
    }
}

enum TabDestination {
    case previous, next, last, number(Int)

    init?(_ tab: yen_action_goto_tab_e) {
        switch tab {
        case YEN_GOTO_TAB_PREVIOUS: self = .previous
        case YEN_GOTO_TAB_NEXT: self = .next
        case YEN_GOTO_TAB_LAST: self = .last
        default:
            guard tab.rawValue > 0 else { return nil }
            self = .number(Int(tab.rawValue))
        }
    }

    func index(count: Int, selected: Int?) -> Int? {
        guard count > 0 else { return nil }
        if case .number(let value) = self { return value > 0 ? min(value, count) - 1 : nil }
        guard let selected, (0..<count).contains(selected) else { return nil }
        switch self {
        case .previous: return selected == 0 ? count - 1 : selected - 1
        case .next: return selected == count - 1 ? 0 : selected + 1
        case .last: return count - 1
        case .number: return nil
        }
    }
}

extension TerminalCommand.Direction {
    init?(native: yen_action_split_direction_e) {
        switch native {
        case YEN_SPLIT_DIRECTION_LEFT: self = .left
        case YEN_SPLIT_DIRECTION_RIGHT: self = .right
        case YEN_SPLIT_DIRECTION_UP: self = .up
        case YEN_SPLIT_DIRECTION_DOWN: self = .down
        default: return nil
        }
    }
}

extension YEN.Config {
    var canApply: Bool { loaded && config != nil }

    var backgroundImageOpacity: Double {
        guard let config = self.config else { return 1 }
        var v: Float = 1
        let key = "background-image-opacity"
        _ = yen_config_get(config, &v, key, UInt(key.lengthOfBytes(using: .utf8)))
        return Double(v)
    }
}

extension QuickTerminalSize {
    init(from cStruct: yen_config_quick_terminal_size_s) {
        self.primary = Size(from: cStruct.primary)
        self.secondary = Size(from: cStruct.secondary)
    }
}

extension QuickTerminalSize.Size {
    init?(from cStruct: yen_quick_terminal_size_s) {
        switch cStruct.tag {
        case YEN_QUICK_TERMINAL_SIZE_NONE:
            return nil
        case YEN_QUICK_TERMINAL_SIZE_PERCENTAGE:
            self = .percentage(cStruct.value.percentage)
        case YEN_QUICK_TERMINAL_SIZE_PIXELS:
            self = .pixels(cStruct.value.pixels)
        default:
            assertionFailure()
            return nil
        }
    }
}

extension NSColor {
    /// Create a color from a YEN color.
    convenience init(yen: yen_config_color_s) {
        let red = Double(yen.r) / 255
        let green = Double(yen.g) / 255
        let blue = Double(yen.b) / 255
        self.init(red: red, green: green, blue: blue, alpha: 1)
    }
}

extension NSPasteboard {
    /// The pasteboard for the YEN enum type. Returns nil for locations
    /// macOS can't serve; callers report those as unsupported.
    static func yen(_ clipboard: yen_clipboard_e) -> NSPasteboard? {
        switch clipboard {
        case YEN_CLIPBOARD_STANDARD:
            return Self.general

        case YEN_CLIPBOARD_SELECTION:
            return Self.yenSelection

        case YEN_CLIPBOARD_PRIMARY:
            // macOS has no primary selection.
            return nil

        default:
            return nil
        }
    }
}

#if DEBUG && YEN_VT_DEBUG
import Foundation

@MainActor
final class DeveloperPhysicalLeaf<Session: AnyObject> {
    struct Fit: Equatable {
        let widthPoints, heightPoints: Double
        let backingScale: UInt32
    }

    @MainActor final class Ticket {
        fileprivate weak var owner: AnyObject?
        fileprivate weak var window: AnyObject?
        fileprivate let scale: Double
        fileprivate var fit: Fit?
        fileprivate var font: Data?
        fileprivate var attempted: Fit?
        fileprivate var attached = false

        fileprivate init(_ owner: AnyObject, _ window: AnyObject, _ scale: Double) {
            self.owner = owner
            self.window = window
            self.scale = scale
        }
    }

    // Capture immutable launch arguments, insets and point size in the host adapter.
    typealias FactoryV2 = @MainActor (UUID, Fit, Data, inout UInt8) -> Session?
    typealias Current = @MainActor (UUID, AnyObject, AnyObject, Double) -> Bool
    let id = UUID()
    private let current: Current
    private let makeV2: FactoryV2
    private let attach: @MainActor (Session, Ticket) -> Void
    private let dispose: @MainActor (Session) -> Void
    private var ticket: Ticket?
    private var session: Session?
    private var opening = false
    private(set) var closed = false

    init(current: @escaping Current, makeV2: @escaping FactoryV2,
         attach: @escaping @MainActor (Session, Ticket) -> Void,
         dispose: @escaping @MainActor (Session) -> Void) {
        self.current = current
        self.makeV2 = makeV2
        self.attach = attach
        self.dispose = dispose
    }

    isolated deinit { close() }

    func mount(owner: AnyObject, window: AnyObject, scale: Double) -> Ticket? {
        guard !closed else { return nil }
        guard scale == 1 || scale == 2 else { ticket = nil; return nil }
        if let ticket, ticket.owner === owner, ticket.window === window, ticket.scale == scale { return ticket }
        ticket = Ticket(owner, window, scale)
        return ticket
    }

    func detach(_ source: Ticket) {
        if ticket === source { ticket = nil }
    }

    func close() {
        closed = true
        ticket = nil
        let child = session
        session = nil
        if let child { dispose(child) }
    }

    func font(_ data: Data, for source: Ticket) {
        guard ticket === source, session == nil, source.font == nil, !data.isEmpty else { return }
        source.font = data
        advance()
    }

    func layout(width: Double, height: Double, for source: Ticket) {
        guard ticket === source else { return }
        guard width.isFinite, height.isFinite, width > 0, height > 0 else { source.fit = nil; return }
        source.fit = Fit(widthPoints: width, heightPoints: height, backingScale: UInt32(source.scale))
        advance()
    }

    private func eligible(_ source: Ticket, _ fit: Fit) -> Bool {
        guard let owner = source.owner, let window = source.window else { return false }
        return current(id, owner, window, source.scale) && ticket === source && source.fit == fit
    }

    private func advance() {
        guard !opening else { return }
        opening = true
        defer { opening = false }
        while let source = ticket, !source.attached, let fit = source.fit {
            guard eligible(source, fit) else { return }
            if let session {
                source.attached = true
                attach(session, source)
                continue
            }
            guard let font = source.font, source.attempted != fit else { return }
            source.attempted = fit
            var needsLayout = UInt8.max
            guard let child = makeV2(id, fit, font, &needsLayout) else {
                if needsLayout == 1 { continue }
                return close()
            }
            guard needsLayout == 0, eligible(source, fit) else {
                close()
                return dispose(child)
            }
            session = child
            source.attached = true
            attach(child, source)
        }
    }
}
#endif

#if DEBUG && YEN_VT_DEBUG
struct DeveloperLayoutQueue {
    private(set) var target: CGSize = .zero
    private(set) var generation = UUID()

    mutating func invalidate() { generation = UUID() }

    mutating func update(_ size: CGSize) {
        guard size != target else { return }
        target = size
        invalidate()
    }

    func accepts(_ token: UUID, bounds: CGSize, content: CGSize, scale: CGFloat) -> Bool {
        guard token == generation, scale == 1 || scale == 2,
              [target.width, target.height, bounds.width, bounds.height, content.width, content.height]
                .allSatisfy({ $0.isFinite && $0 > 0 }) else { return false }
        return (bounds.width * scale).rounded() == (target.width * scale).rounded()
            && (bounds.height * scale).rounded() == (target.height * scale).rounded()
    }
}
#endif
