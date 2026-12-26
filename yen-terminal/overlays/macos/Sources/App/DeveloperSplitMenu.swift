#if DEBUG && YEN_VT_DEBUG
import AppKit
import os

@MainActor
final class DeveloperSplitMenu: NSObject, NSMenuItemValidation {
    private static let logger = AppDelegate.logger

    func install(after anchor: NSMenuItem?) {
        guard directSplitItem == nil, let anchor, let menu = anchor.menu,
              let index = menu.items.firstIndex(where: { $0 === anchor }) else {
            Self.logger.error("Developer split menu unavailable")
            return
        }
        let item = NSMenuItem(title: "Split Right with Direct VT", action: #selector(splitDirectVT(_:)), keyEquivalent: "")
        item.target = self
        menu.insertItem(item, at: index + 1)
        directSplitItem = item
    }

    func validateMenuItem(_ menuItem: NSMenuItem) -> Bool {
        menuItem === directSplitItem && directSplitTarget != nil
    }

    private weak var directSplitItem: NSMenuItem?

    var directSplitTarget: (TerminalController, YEN.SurfaceView)? {
        guard directSplitItem != nil, YEN.DirectSurface.shutdown.acceptingLaunches, !YEN.DirectSurface.shutdown.draining,
              NSApp.isActive, let window = NSApp.keyWindow as? TerminalWindow,
              window.attachedSheet == nil, window.isVisible,
              let controller = window.windowController as? TerminalController, controller.window === window,
              let anchor = controller.focusedSurface, anchor.window === window,
              window.firstResponder === anchor, controller.surfaceTree.contains(anchor),
              !controller.commandPaletteIsShowing, anchor.canHostDeveloperSplit,
              anchor.surfaceModel != nil, !anchor.processExited,
              !PersistentSessions.isEnabled, PaneSessionState.of(paneID: anchor.id) == .local
        else { return nil }
        return (controller, anchor)
    }

    @objc private func splitDirectVT(_ sender: NSMenuItem) {
        guard sender === directSplitItem, let (controller, anchor) = directSplitTarget,
              let factory = controller.yen.paneFactory else { NSSound.beep(); return }
        do {
            guard let leaf = try controller.insertSplit(at: anchor, direction: .right, make: factory.makeDeveloperSplit)
            else { NSSound.beep(); return }
            pendingSplitFocus = leaf
            focusInsertedSplit(leaf, from: anchor, in: controller)
        } catch {
            Self.logger.error("Could not create the developer VT split")
            NSSound.beep()
        }
    }

    private weak var pendingSplitFocus: YEN.SurfaceView?

    private func focusInsertedSplit(
        _ leaf: YEN.SurfaceView, from anchor: YEN.SurfaceView, in controller: TerminalController,
        delay: TimeInterval = 0
    ) {
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self, weak leaf, weak anchor, weak controller] in
            guard let self, let leaf, let anchor, let controller, self.pendingSplitFocus === leaf,
                  let (owner, current) = self.directSplitTarget, owner === controller, current === anchor,
                  let window = controller.window, controller.surfaceTree.contains(leaf),
                  leaf.isDeveloperSplit, !leaf.processExited else { return }
            // Wait for the child before giving the wrapper the keyboard.
            guard leaf.window === window, !leaf.isHiddenOrHasHiddenAncestor,
                  leaf.subviews.contains(where: { $0.window === window && $0.acceptsFirstResponder }) else {
                if delay < 0.4 {
                    self.focusInsertedSplit(leaf, from: anchor, in: controller, delay: max(0.05, delay * 2))
                }
                return
            }
            self.pendingSplitFocus = nil
            window.makeFirstResponder(leaf)
        }
    }
}
#endif
