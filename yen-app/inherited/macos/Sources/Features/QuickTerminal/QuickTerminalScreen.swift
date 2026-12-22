import Cocoa

enum QuickTerminalScreen {
    case main
    case mouse
    case menuBar

    init?(fromYENConfig string: String) {
        switch string {
        case "main":
            self = .main

        case "mouse":
            self = .mouse

        case "macos-menu-bar":
            self = .menuBar

        default:
            return nil
        }
    }

    var screen: NSScreen? {
        switch self {
        case .main:
            return NSScreen.main

        case .mouse:
            let mouseLoc = NSEvent.mouseLocation
            return NSScreen.at(mouseLoc) ?? NSScreen.main

        case .menuBar:
            return NSScreen.screens.first
        }
    }
}
