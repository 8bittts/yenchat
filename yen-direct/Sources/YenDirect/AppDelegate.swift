// The application: the standard menus, one pane window, quit tears the pane
// down, and the app ends when its window closes.
import AppKit

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    private let selfTestReport: String?
    private var controller: PaneWindowController?
    private var selfTest: SelfTest?

    init(selfTestReport: String?) {
        self.selfTestReport = selfTestReport
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.mainMenu = Self.mainMenu()
        let pasteboard: NSPasteboard = selfTestReport == nil ? .general : NSPasteboard(name: SelfTest.pasteboardName)
        do {
            let controller = try PaneWindowController(pasteboard: pasteboard)
            self.controller = controller
            controller.show()
            NSApp.activate()
            if let report = selfTestReport {
                let test = SelfTest(controller: controller, reportPath: report)
                selfTest = test
                // A run loop timer, not a main-queue block: the test spins the
                // run loop while it waits, and the pane's events arrive on the
                // main queue, which a nested spin inside a main-queue block
                // would never drain.
                let timer = Timer(timeInterval: 0.5, repeats: false) { _ in
                    MainActor.assumeIsolated { test.run() }
                }
                RunLoop.main.add(timer, forMode: .default)
            }
        } catch {
            FileHandle.standardError.write(Data("yen-direct: cannot start the pane: \(error)\n".utf8))
            exit(1)
        }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        selfTestReport == nil
    }

    func applicationWillTerminate(_ notification: Notification) {
        controller?.tearDown()
    }

    private static func mainMenu() -> NSMenu {
        let main = NSMenu()
        let appItem = NSMenuItem()
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "Quit YEN Direct", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appItem.submenu = appMenu
        main.addItem(appItem)
        let editItem = NSMenuItem()
        let edit = NSMenu(title: "Edit")
        edit.addItem(withTitle: "Paste", action: #selector(PaneWindowController.paste(_:)), keyEquivalent: "v")
        editItem.submenu = edit
        main.addItem(editItem)
        return main
    }
}
