import AppKit
import Combine
import SwiftUI
import UniformTypeIdentifiers

/// How often SwiftUI ran the shipped bodies: a pane's body makes 1 surface, a header's body makes 1 drag source.
@MainActor enum Runs {
    static var pane = 0
    static var header = 0
}

struct RemotePaneIdentity { let displayName: String }

enum YEN {
    final class App: ObservableObject {
        @Published var config = Config()
    }
    struct Config {
        enum DragHandle { case never, always }
        enum MacOSTitlebarStyle { case native, transparent, tabs, hidden }
        var dragHandle = DragHandle.always
        var splitDividerColor = Color.gray
        var unfocusedSplitFill = Color.black
        var unfocusedSplitOpacity = 0.3
    }
    struct ChildExitedMessage { let text: String }
    struct SurfaceModel {
        enum Command { case equalize }
        var foregroundPID: Int?
        func send(_ command: Command) {}
    }
    struct SurfaceSize { let columns: Int }
    static func moveFocus(to surface: SurfaceView) {}

    /// The values the shipped pane publishes, under the same names.
    final class SurfaceView: NSView, ObservableObject, Codable, Identifiable {
        struct DerivedConfig { var backgroundColor: Color; var backgroundOpacity = 1.0 }
        let id = UUID()
        @Published var title = "Terminal"
        @Published var pwd: String?
        @Published var focusInstant: ContinuousClock.Instant?
        @Published var childExitedMessage: ChildExitedMessage?
        @Published var backgroundColor: Color?
        @Published var derivedConfig = DerivedConfig(backgroundColor: Color(red: 0.1, green: 0.1, blue: 0.12))
        @Published var bell = false
        @Published var mouseLocationInSurface: CGPoint?
        @Published var mouseOverSurface = false
        @Published var surfaceSize: SurfaceSize?
        @Published var cellSize = CGSize.zero
        var surfaceModel: SurfaceModel? = SurfaceModel(foregroundPID: nil)
        var remotePaneIdentity: RemotePaneIdentity? { nil }
        var effectiveWorkingDirectory: String? { pwd }
        let agentWorkingDirectoryState = AgentWorkingDirectoryState()

        init() { super.init(frame: .zero) }
        required init?(coder: NSCoder) { fatalError() }
        required convenience init(from decoder: Decoder) throws { self.init() }
        func encode(to encoder: Encoder) throws {}
    }

    /// The shipped one observes the pane and draws its bell and its exit by itself.
    struct InspectableSurface: View {
        @ObservedObject var surfaceView: SurfaceView
        let isSplit: Bool
        init(surfaceView: SurfaceView, isSplit: Bool) {
            Runs.pane += 1
            self.surfaceView = surfaceView
            self.isSplit = isSplit
        }
        var body: some View {
            ZStack(alignment: .bottom) {
                surfaceView.backgroundColor ?? surfaceView.derivedConfig.backgroundColor
                if surfaceView.childExitedMessage != nil { Color.red.frame(height: 12) }
                if surfaceView.bell { Rectangle().strokeBorder(Color.yellow, lineWidth: 3) }
            }
        }
    }

    struct SurfaceDragSource: View {
        init(surfaceView: SurfaceView, isDragging: Binding<Bool>, isHovering: Binding<Bool>) { Runs.header += 1 }
        var body: some View { Color.clear }
    }

    struct DraggingSurfaceKey: PreferenceKey {
        static var defaultValue: UUID?
        static func reduce(value: inout UUID?, nextValue: () -> UUID?) { value = nextValue() ?? value }
    }
}

extension UTType { static let yenSurfaceId = UTType(exportedAs: "com.yenchat.test.surface") }
extension YEN.SurfaceView: Transferable {
    static var transferRepresentation: some TransferRepresentation {
        DataRepresentation(contentType: .yenSurfaceId) { _ in Data() } importing: { _ in YEN.SurfaceView() }
    }
}

struct FocusedSurfaceKey: FocusedValueKey { typealias Value = YEN.SurfaceView }
extension FocusedValues {
    var yenSurfaceView: YEN.SurfaceView? {
        get { self[FocusedSurfaceKey.self] }
        set { self[FocusedSurfaceKey.self] = newValue }
    }
}
struct LastFocusedSurfaceKey: EnvironmentKey { static let defaultValue: Weak<YEN.SurfaceView>? = nil }
extension EnvironmentValues {
    var yenLastFocusedSurface: Weak<YEN.SurfaceView>? {
        get { self[LastFocusedSurfaceKey.self] }
        set { self[LastFocusedSurfaceKey.self] = newValue }
    }
}

final class AgentWorkingDirectoryState: ObservableObject { @Published var report: Int? }


@MainActor final class SplitPaneLabelSettings: ObservableObject {
    static let shared = SplitPaneLabelSettings()
    @Published var paneStyle = PaneStyle.comfortable
    @Published var isEnabled = true
    @Published var isWorktreeNamingEnabled = false
}
@MainActor final class SplitPaneWorktreeLabelStore: ObservableObject {
    static let shared = SplitPaneWorktreeLabelStore()
    func label(forWorkingDirectory: String?) -> String? { nil }
    func watch(workingDirectory: String?) async {}
}
enum RemotePanes {
    @MainActor static func paneProcessEnded(_ surface: YEN.SurfaceView) {}
    static func arguments(of pid: pid_t) -> [String] { [] }
}
enum PaneSessionRecords { static func isLive(_ id: UUID) -> Bool { false } }
enum PersistentSessions {
    static func socketDirectory() -> String { "" }
    static func sessionName(for id: UUID) -> String { id.uuidString }
    static func ttyRecordPath(for id: UUID, socketDirectory: String) -> String { "" }
}
enum SettingsSpacing {
    static let iconTextSpacing: CGFloat = 6
    static let controlSpacing: CGFloat = 8
}
extension ColorScheme {
    init(on background: Color) { self = NSColor(background).isLightColor ? .light : .dark }
}
final class TerminalController { @Published var surfaceTree = SplitTree<YEN.SurfaceView>() }
final class WorkspaceTabAccessory: NSView {
    func install(_ view: NSView, for window: NSWindow) {}
    func updateTrailingContent() {}
}
enum PaneStyle { case comfortable, compact }
enum WindowBorderPreferences {
    static let defaultAuraColorHex = "#FF5100"
    static func clampedWidth(_ width: Double) -> Double { width }
    static func clampedRadius(_ radius: Double) -> Double { radius }
}
enum WindowBorderGradientResolver { static func contrastRatio(of a: NSColor, against b: NSColor) -> Double { YENAccentContrast.ratio(a, b) } }
extension Color { init?(hex: String) { self = .yenBrand } }
