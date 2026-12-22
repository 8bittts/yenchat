import AppKit
import SwiftUI

@MainActor final class Model: ObservableObject {
    @Published var tree: SplitTree<YEN.SurfaceView>
    @Published var focused: YEN.SurfaceView
    let app: YEN.App
    init(tree: SplitTree<YEN.SurfaceView>, focused: YEN.SurfaceView, app: YEN.App) {
        self.tree = tree
        self.focused = focused
        self.app = app
    }
}

struct Panes: View {
    @ObservedObject var model: Model
    let effects: WindowBorderEffects

    var body: some View {
        let outline = WindowBorderOverlay(
            gradient: .init(startColor: .orange, endColor: .yellow), width: 3, radius: 10,
            chromeMode: .native, isFocused: true, useDashedUnfocusedStyle: false, effects: effects
        )
        TerminalSplitTreeView(tree: model.tree, alignsWithTabBar: true) { _ in }
            .environment(\.paneOutline, PaneOutline(target: .pane(model.focused.id), overlay: outline))
            .environment(\.yenLastFocusedSurface, Weak(model.focused))
            .environmentObject(model.app)
    }
}

@MainActor func pass(_ seconds: Double) { RunLoop.main.run(until: Date() + seconds) }

/// The panes in a window that is never ordered in.
@MainActor func host(_ model: Model, effects: WindowBorderEffects = .none) -> NSWindow {
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 900, height: 400), styleMask: [.borderless],
                          backing: .buffered, defer: true)
    window.isReleasedWhenClosed = false
    window.contentView = NSHostingView(rootView: Panes(model: model, effects: effects))
    window.contentView?.layoutSubtreeIfNeeded()
    pass(0.1)
    return window
}

@MainActor func drawing(_ window: NSWindow) -> Data {
    let view = window.contentView!
    view.layoutSubtreeIfNeeded()
    let bitmap = view.bitmapImageRepForCachingDisplay(in: view.bounds)!
    view.cacheDisplay(in: view.bounds, to: bitmap)
    return bitmap.representation(using: .png, properties: [:])!
}

@MainActor func views<View: NSView>(_ type: View.Type, in view: NSView) -> [View] {
    view.subviews.flatMap { views(type, in: $0) } + [view as? View].compactMap(\.self)
}

@MainActor func report() throws {
    let left = YEN.SurfaceView(), right = YEN.SurfaceView()
    let tree = try SplitTree(view: left).inserting(view: right, at: left, direction: .right)
    let model = Model(tree: tree, focused: right, app: YEN.App())
    let live = host(model)
    var last = drawing(live)

    /// Makes the change, then compares the panes with ones built after it, which cannot be stale.
    func step(_ name: String, draws: Bool = true, _ change: () throws -> Void) rethrows {
        Runs.pane = 0
        Runs.header = 0
        try change()
        pass(0.3)
        let runs = "pane=\(Runs.pane) header=\(Runs.header)"
        let rebuilt = host(Model(tree: model.tree, focused: model.focused, app: model.app))
        defer { rebuilt.contentView = nil }
        let deadline = Date() + 10
        var now = drawing(live), fresh = drawing(rebuilt)
        while now != fresh || (now != last) != draws, Date() < deadline {
            pass(0.1)
            now = drawing(live)
            fresh = drawing(rebuilt)
        }
        print("\(name): \(now == last ? "same" : "changed") \(now == fresh ? "current" : "stale")\(draws ? "" : " " + runs)")
        last = now
    }

    step("mouse", draws: false) {
        for x in 0..<50 { left.mouseLocationInSurface = CGPoint(x: x, y: 5); pass(0.01) }
    }
    step("grid", draws: false) { for n in 0..<20 { left.surfaceSize = .init(columns: n); left.cellSize.width += 1; pass(0.01) } }
    step("bell") { left.bell = true }
    step("bell end") { left.bell = false }
    step("title") { left.title = "make release" }
    step("folder") { left.pwd = "/usr/share" }
    step("theme") { left.derivedConfig = .init(backgroundColor: Color(red: 0.95, green: 0.93, blue: 0.85)) }
    step("color") { left.backgroundColor = Color(red: 0.2, green: 0.1, blue: 0.4) }
    step("color end") { left.backgroundColor = nil }
    step("focus") { model.focused = left; left.focusInstant = .now }
    step("theme of the other pane") { right.derivedConfig = .init(backgroundColor: Color(red: 0.9, green: 0.95, blue: 1)) }

    // The header reads the program again for 2.5 seconds after a change. Only the change itself
    // may show the 2 below. This program is `top`, so its own process gives the pane that mark.
    pass(3)
    left.surfaceModel?.foregroundPID = Int(getpid())
    step("program") { left.focusInstant = .now }
    pass(3)
    left.surfaceModel?.foregroundPID = nil
    step("exit") { left.childExitedMessage = .init(text: "ended") }
    step("compact") { SplitPaneLabelSettings.shared.paneStyle = .compact }
    step("comfortable") { SplitPaneLabelSettings.shared.paneStyle = .comfortable }
    try step("swap") { model.tree = try SplitTree(view: right).inserting(view: left, at: right, direction: .right) }
    step("title after the swap") { left.title = "make clean" }

    var effects = WindowBorderEffects.none
    effects.sparkEnabled = true
    effects.auraEnabled = true
    let lit = Model(tree: tree, focused: right, app: YEN.App())
    let window = host(lit, effects: effects)
    func outline(_ name: String) {
        let sparks = views(WindowBorderSparkLayerView.self, in: window.contentView!)
        let auras = views(WindowBorderAuraLayerView.self, in: window.contentView!)
        let frames = sparks.map { $0.convert($0.bounds, to: nil).minX < 450 ? "left" : "right" }
        print("\(name): spark=\(frames) moving=\(sparks.allSatisfy(\.isTraveling)) laps=\(sparks.map(\.travelBuildCount)) aura=\(auras.count) pulsing=\(auras.allSatisfy(\.isPulsing))")
    }
    outline("lit")
    for x in 0..<50 { right.mouseLocationInSurface = CGPoint(x: x, y: 5); pass(0.01) }
    right.title = "deploy"
    right.bell = true
    right.derivedConfig = .init(backgroundColor: .black)
    pass(0.3)
    outline("lit after 50 mouse moves and 3 changes")
    lit.focused = left
    left.focusInstant = .now
    pass(0.3)
    outline("lit after a focus change")
}

NSApplication.shared.setActivationPolicy(.prohibited)
try MainActor.assumeIsolated { try report() }
