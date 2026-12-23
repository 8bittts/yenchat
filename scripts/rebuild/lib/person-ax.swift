// The one tool with which 130-person-checks.ts reads and drives the verify copy
// (`_docs/16-rebuild.md` → Person checks). It reads the copy's Accessibility
// tree and acts through it, and sends a key to the recorded pid only. A click
// sent to a pid reaches no view, so a click is a real one: only at a point where
// the copy is on top, and the pointer goes back.
// It never uses System Events or the clipboard.
//
//   person-ax <pid> <bundle path> <idle s> <own event, epoch s or 0> <command> ...
//   person-ax image <command> ...
//   person-ax here
//
// Every command first checks that the pid still runs the bundle, that the
// screen is not locked, that no privacy prompt shows, and that nobody touched
// the Mac for <idle s>. A click this tool sent may reset that clock, so the
// clock then only has to reach back to the own event.
// Exit: 0 done, 1 not found or refused by the app, 2 usage, 3 no Accessibility
// permission, 4 the operator is back, 5 a prompt shows, 6 another process.
import AppKit
import ApplicationServices
import AVFoundation
import Darwin

func out(_ value: Any) {
    let data = try! JSONSerialization.data(withJSONObject: value, options: [.sortedKeys, .fragmentsAllowed])
    print(String(decoding: data, as: UTF8.self))
}
func stop(_ code: Int32, _ why: String) -> Never {
    FileHandle.standardError.write(Data((why + "\n").utf8))
    exit(code)
}

var args = Array(CommandLine.arguments.dropFirst())

// MARK: pictures

/// A picture whose left half is red and whose right half is blue.
func halves(_ width: Int, _ height: Int, split: Int) -> CGImage {
    let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
                            space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue)!
    context.setFillColor(CGColor(srgbRed: 1, green: 0, blue: 0, alpha: 1))
    context.fill(CGRect(x: 0, y: 0, width: split, height: height))
    context.setFillColor(CGColor(srgbRed: 0, green: 0, blue: 1, alpha: 1))
    context.fill(CGRect(x: split, y: 0, width: width - split, height: height))
    return context.makeImage()!
}
/// 2 s of H.264 in which the edge between red and blue moves.
func clip(_ path: String) {
    let writer = try! AVAssetWriter(outputURL: URL(fileURLWithPath: path), fileType: .mov)
    let input = AVAssetWriterInput(mediaType: .video, outputSettings: [AVVideoCodecKey: AVVideoCodecType.h264,
                                                                       AVVideoWidthKey: 320, AVVideoHeightKey: 200])
    let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: nil)
    writer.add(input)
    writer.startWriting()
    writer.startSession(atSourceTime: .zero)
    for i in 0..<60 {
        while !input.isReadyForMoreMediaData { usleep(2000) }
        var buffer: CVPixelBuffer?
        CVPixelBufferCreate(nil, 320, 200, kCVPixelFormatType_32ARGB, nil, &buffer)
        CVPixelBufferLockBaseAddress(buffer!, [])
        CGContext(data: CVPixelBufferGetBaseAddress(buffer!), width: 320, height: 200, bitsPerComponent: 8,
                  bytesPerRow: CVPixelBufferGetBytesPerRow(buffer!), space: CGColorSpace(name: CGColorSpace.sRGB)!,
                  bitmapInfo: CGImageAlphaInfo.noneSkipFirst.rawValue)!
            .draw(halves(320, 200, split: 20 + i * 4), in: CGRect(x: 0, y: 0, width: 320, height: 200))
        CVPixelBufferUnlockBaseAddress(buffer!, [])
        adaptor.append(buffer!, withPresentationTime: CMTime(value: CMTimeValue(i), timescale: 30))
    }
    input.markAsFinished()
    let done = DispatchSemaphore(value: 0)
    writer.finishWriting { done.signal() }
    done.wait()
    guard writer.status == .completed else { stop(1, "no clip: \(writer.error.map { "\($0)" } ?? "")") }
}

struct Picture {
    let width: Int, height: Int
    var data: [UInt8]
    init(_ path: String) {
        guard let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil),
              let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else { stop(1, "no picture at \(path)") }
        width = image.width
        height = image.height
        data = [UInt8](repeating: 0, count: width * height * 4)
        data.withUnsafeMutableBytes { raw in
            let context = CGContext(data: raw.baseAddress, width: image.width, height: image.height, bitsPerComponent: 8,
                                    bytesPerRow: image.width * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
            context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
        }
    }
    func at(_ x: Int, _ y: Int) -> [Int] { let i = (y * width + x) * 4; return (0..<4).map { Int(data[i + $0]) } }
}

func pictures(_ a: [String]) {
    switch a.first {
    case "diff":
        guard a.count == 3 else { stop(2, "image diff <a> <b>") }
        let one = Picture(a[1]), two = Picture(a[2])
        guard one.width == two.width, one.height == two.height else { return out(["same_size": false]) }
        var box = (Int.max, Int.max, -1, -1), count = 0
        for y in 0..<one.height { for x in 0..<one.width {
            let p = one.at(x, y), q = two.at(x, y)
            if zip(p, q).contains(where: { abs($0 - $1) > 24 }) {
                count += 1
                box = (min(box.0, x), min(box.1, y), max(box.2, x), max(box.3, y))
            }
        } }
        out(["same_size": true, "pixels": count, "x": count > 0 ? box.0 : 0, "y": count > 0 ? box.1 : 0,
             "w": count > 0 ? box.2 - box.0 + 1 : 0, "h": count > 0 ? box.3 - box.1 + 1 : 0])
    case "look":
        // The part of a rectangle, given in fractions of the picture, that each kind of pixel covers.
        guard a.count == 6, let x = Double(a[2]), let y = Double(a[3]), let w = Double(a[4]), let h = Double(a[5]) else {
            stop(2, "image look <png> <x> <y> <w> <h>")
        }
        let p = Picture(a[1])
        var alpha = 0, red = 0, green = 0, blue = 0, warm = 0, n = 0, ink = 0, first: [Int]?
        var left = p.width, top = p.height, right = -1, bottom = -1
        for py in Int(y * Double(p.height))..<min(p.height, Int((y + h) * Double(p.height))) {
            for px in Int(x * Double(p.width))..<min(p.width, Int((x + w) * Double(p.width))) {
                let c = p.at(px, py)
                n += 1; alpha += c[3]; red += c[0]; green += c[1]; blue += c[2]
                if c[0] > 170, c[0] - c[2] > 80 {
                    warm += 1
                    left = min(left, px); top = min(top, py); right = max(right, px); bottom = max(bottom, py)
                }
                first = first ?? c
                if zip(c, first!).contains(where: { abs($0 - $1) > 40 }) { ink += 1 }
            }
        }
        guard n > 0 else { stop(1, "an empty rectangle") }
        let mean = { (sum: Int) in (Double(sum) / Double(n) * 10).rounded() / 10 }
        out(["alpha": mean(alpha), "red": mean(red), "green": mean(green), "blue": mean(blue), "warm": warm,
             // The highest warm pixel, and the pixels unlike the first one.
             "warm_top": top, "ink": ink, "warm_box": warm > 0 ? [left, top, right - left + 1, bottom - top + 1] : [0, 0, 0, 0],
             "width": p.width, "height": p.height])
    case "halves":
        guard a.count == 2, let to = CGImageDestinationCreateWithURL(URL(fileURLWithPath: a[1]) as CFURL, "public.png" as CFString, 1, nil)
        else { stop(2, "image halves <png>") }
        CGImageDestinationAddImage(to, halves(1200, 800, split: 600), nil)
        guard CGImageDestinationFinalize(to) else { stop(1, "no picture written") }
        out(["done": "halves"])
    case "clip":
        guard a.count == 2 else { stop(2, "image clip <mov>") }
        clip(a[1])
        out(["done": "clip"])
    default: stop(2, "image diff|look|halves|clip")
    }
}
func idle() -> Double {
    CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: CGEventType(rawValue: ~0)!)
}
func windowList(_ options: CGWindowListOption) -> [[String: Any]] {
    CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]] ?? []
}
/// The processes in whose windows macOS asks the user for something.
let ASKERS: Set<String> = ["UserNotificationCenter", "CoreServicesUIAgent", "SecurityAgent", "universalAccessAuthWarn",
                           "LocalAuthenticationRemoteService", "coreautha"]
/// The texts of each window of a process that asks.
func notices(_ asker: pid_t) -> [[String]] {
    many(AXUIElementCreateApplication(asker), kAXWindowsAttribute).map { many($0, kAXChildrenAttribute).map { words($0, kAXValueAttribute) } }
}
/// Whether every window only says that another app crashed; a text it does not know is a question.
func crashElsewhere(_ notices: [[String]]) -> Bool {
    !notices.isEmpty && notices.allSatisfy { notice in
        guard let title = notice.first(where: { !$0.isEmpty }) else { return false }
        return title.hasSuffix(" quit unexpectedly.") && !title.hasPrefix("YEN") && !title.hasPrefix("yen")
    }
}
func prompt() -> String? {
    windowList([.optionOnScreenOnly]).first {
        ASKERS.contains($0[kCGWindowOwnerName as String] as? String ?? "")
            && !crashElsewhere(notices($0[kCGWindowOwnerPID as String] as? pid_t ?? 0))
    }?[kCGWindowOwnerName as String] as? String
}
/// The UUID of the main display, by which the app keeps a wallpaper.
func mainDisplay() -> String {
    CGDisplayCreateUUIDFromDisplayID(CGMainDisplayID()).map { CFUUIDCreateString(nil, $0.takeRetainedValue()) as String } ?? ""
}
/// Whether the kernel runs in a virtual machine; a Mac that does not say so is a real one.
func virtual() -> Bool {
    var value: Int32 = 0, size = MemoryLayout<Int32>.size
    return sysctlbyname("kern.hv_vmm_present", &value, &size, nil, 0) == 0 && value == 1
}
/// macOS refuses for a moment when its permission service has no file left to open, and a process keeps
/// that answer, so the tool starts itself again to ask once more. It returns when 40 seconds have passed;
/// call it only before the command has acted.
func askAgain() {
    let name = "YEN_PERSON_AX_ASKED", now = Date().timeIntervalSince1970
    let first = Double(ProcessInfo.processInfo.environment[name] ?? "") ?? now
    guard now - first < 40 else { return }
    setenv(name, String(first), 1)
    usleep(500_000)
    var again = CommandLine.arguments.map { strdup($0) } + [nil]
    execv(Bundle.main.executablePath ?? CommandLine.arguments[0], &again)
}
/// Whether this process may use Accessibility.
func trusted() -> Bool {
    if AXIsProcessTrusted() { return true }
    askAgain()
    return false
}

let session = CGSessionCopyCurrentDictionary() as? [String: Any] ?? [:]

if args.first == "image" { pictures(Array(args.dropFirst())); exit(0) }
if args.first == "here" {
    // Before a launch, when there is no pid yet.
    out(["idle": Int(idle()), "locked": session["CGSSessionScreenIsLocked"] as? Bool ?? false, "prompt": prompt() ?? "",
         "trusted": trusted(), "clipboard": NSPasteboard.general.changeCount, "virtual": virtual()])
    exit(0)
}

// MARK: the guard

guard args.count >= 5, let pid = pid_t(args[0]), let least = Double(args[2]), let own = Double(args[3]) else {
    stop(2, "person-ax <pid> <bundle> <idle s> <own event> <command>")
}
let bundle = args[1], command = args[4]
args = Array(args.dropFirst(5))

func executable(_ pid: pid_t) -> String {
    var buffer = [CChar](repeating: 0, count: Int(MAXPATHLEN) * 4)
    return proc_pidpath(pid, &buffer, UInt32(buffer.count)) > 0 ? String(cString: buffer) : ""
}
guard executable(pid).hasPrefix(bundle + "/Contents/MacOS/") else { stop(6, "pid \(pid) does not run the copy") }
if session["CGSSessionScreenIsLocked"] as? Bool == true { stop(4, "the screen is locked") }
if let asker = prompt() { stop(5, "a prompt of \(asker) shows") }
let quiet = own > 0 ? min(least, Date().timeIntervalSince1970 - own - 1) : least
if idle() < quiet { stop(4, "the operator is back: idle for \(Int(idle())) s") }
guard trusted() else { stop(3, "no Accessibility permission for the process that runs this") }

// MARK: the Accessibility tree

let app = AXUIElementCreateApplication(pid)
AXUIElementSetAttributeValue(app, "AXManualAccessibility" as CFString, kCFBooleanTrue)
AXUIElementSetMessagingTimeout(app, 3)
// The app refuses with the same service, and every later read would take the refusal for an app without windows.
var windowsAtStart: CFTypeRef?
let answer = AXUIElementCopyAttributeValue(app, kAXWindowsAttribute as CFString, &windowsAtStart)
if answer == .apiDisabled || answer == .cannotComplete {
    askAgain()
    stop(1, "the copy does not answer: Accessibility error \(answer.rawValue)")
}

func get(_ e: AXUIElement, _ key: String) -> CFTypeRef? {
    var value: CFTypeRef?
    return AXUIElementCopyAttributeValue(e, key as CFString, &value) == .success ? value : nil
}
func many(_ e: AXUIElement, _ key: String) -> [AXUIElement] { get(e, key) as? [AXUIElement] ?? [] }
func words(_ e: AXUIElement, _ key: String) -> String { get(e, key).map { "\($0)" } ?? "" }
func frame(_ e: AXUIElement) -> CGRect {
    var point = CGPoint.zero, size = CGSize.zero
    if let p = get(e, kAXPositionAttribute) { AXValueGetValue(p as! AXValue, .cgPoint, &point) }
    if let s = get(e, kAXSizeAttribute) { AXValueGetValue(s as! AXValue, .cgSize, &size) }
    return CGRect(origin: point, size: size)
}
func numbers(_ r: CGRect) -> [Int] { [r.minX, r.minY, r.width, r.height].map { Int($0.rounded()) } }
func facts(_ e: AXUIElement) -> [String: Any] {
    // SwiftUI gives the value of a picture or a group as a description.
    let value = words(e, kAXValueAttribute)
    return ["role": words(e, kAXRoleAttribute), "title": words(e, kAXTitleAttribute), "label": words(e, kAXDescriptionAttribute),
     "value": value.isEmpty ? words(e, kAXValueDescriptionAttribute) : value, "holder": words(e, kAXPlaceholderValueAttribute), "help": words(e, kAXHelpAttribute), "id": words(e, kAXIdentifierAttribute),
     "selected": words(e, kAXSelectedTextAttribute), "enabled": get(e, kAXEnabledAttribute) as? Bool ?? true,
     "frame": numbers(frame(e))]
}
/// The windows, sheets and panels of the copy, each once.
func surfaces() -> [AXUIElement] {
    var found = many(app, kAXWindowsAttribute)
    for child in many(app, kAXChildrenAttribute) where words(child, kAXRoleAttribute) != kAXMenuBarRole
        && !found.contains(where: { CFEqual($0, child) }) { found.append(child) }
    return found
}
/// Depth first, bounded: a terminal with a long scrollback is one element.
func walk(_ e: AXUIElement, _ depth: Int = 0, _ visit: (AXUIElement) -> Bool) -> Bool {
    if depth > 45 { return false }
    if visit(e) { return true }
    for child in many(e, kAXChildrenAttribute) where walk(child, depth + 1, visit) { return true }
    return false
}
/// An element whose title, label, value, help or placeholder holds the text; "=text" asks for the whole of one of them.
func matches(_ e: AXUIElement, _ role: String, _ text: String) -> Bool {
    guard role.isEmpty || words(e, kAXRoleAttribute) == role else { return false }
    let parts = [kAXTitleAttribute, kAXDescriptionAttribute, kAXValueAttribute, kAXHelpAttribute, kAXPlaceholderValueAttribute].map { words(e, $0) }
    return text.hasPrefix("=") ? parts.contains(String(text.dropFirst())) : text.isEmpty || parts.contains { $0.contains(text) }
}
func all(_ role: String, _ text: String, in roots: [AXUIElement]) -> [AXUIElement] {
    var found: [AXUIElement] = []
    for root in roots { _ = walk(root) { if matches($0, role, text) { found.append($0) }; return false } }
    return found
}
func one(_ usage: String) -> AXUIElement {
    guard args.count >= 2 else { stop(2, usage) }
    let index = args.count > 2 ? Int(args[2]) ?? 0 : 0
    let found = all(args[0], args[1], in: surfaces())
    guard index < found.count else { stop(1, "no \(args[0]) \"\(args[1])\" number \(index), \(found.count) found") }
    return found[index]
}
func window(_ title: String) -> AXUIElement {
    guard let found = many(app, kAXWindowsAttribute).first(where: { words($0, kAXTitleAttribute) == title }) else {
        stop(1, "no window \"\(title)\"")
    }
    return found
}
func done(_ error: AXError, _ what: String) {
    guard error == .success else { stop(1, "\(what): Accessibility error \(error.rawValue)") }
    out(["done": what])
}
func act(_ action: String, _ e: AXUIElement) {
    let found = facts(e)
    done(AXUIElementPerformAction(e, action as CFString), "\(action) \(found["role"]!) \(found["title"]!)\(found["label"]!)")
}

/// macOS puts the newest items of a full menu bar behind a button of its own, and hides them from Accessibility too.
func showHiddenItems() -> Bool {
    guard let bar = NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.MenuBarAgent").first else { return false }
    let agent = AXUIElementCreateApplication(bar.processIdentifier)
    AXUIElementSetMessagingTimeout(agent, 3)
    let items = get(agent, "AXExtrasMenuBar").map { many($0 as! AXUIElement, kAXChildrenAttribute) } ?? []
    guard let button = items.first(where: { words($0, kAXIdentifierAttribute) == "menu-bar-overflow-indicator" }) else { return false }
    return AXUIElementPerformAction(button, kAXPressAction as CFString) == .success
}

/// The item at a path of titles in the menu bar, found without opening a menu.
func menuItem(_ path: [String]) -> AXUIElement {
    // Each question waits 3 s, and an app on a busy Mac can need longer.
    var answer: CFTypeRef?
    for _ in 0..<5 where answer == nil { answer = get(app, kAXMenuBarAttribute) }
    guard let bar = answer else { stop(1, "no menu bar") }
    var at = bar as! AXUIElement
    for (depth, title) in path.enumerated() {
        let items = depth == 0 ? many(at, kAXChildrenAttribute)
            : many(at, kAXChildrenAttribute).flatMap { many($0, kAXChildrenAttribute) }
        guard let next = items.first(where: { words($0, kAXTitleAttribute) == title || (title.hasSuffix("*")
            && words($0, kAXTitleAttribute).hasPrefix(String(title.dropLast()))) }) else {
            stop(1, "no menu item \(path.prefix(depth + 1).joined(separator: " > "))")
        }
        at = next
    }
    return at
}

// MARK: keys, for the copy's pid only

func post(_ event: CGEvent?) {
    guard let event else { stop(1, "no event") }
    event.postToPid(pid)
    usleep(20_000)
}

switch command {
case "tree":
    let role = args.first ?? "", text = args.count > 1 ? args[1] : ""
    out(all(role, text, in: surfaces()).map(facts))
case "press": act(kAXPressAction, one("press <role> <text> [n]"))
case "inc": act(kAXIncrementAction, one("inc <role> <text> [n]"))
case "dec": act(kAXDecrementAction, one("dec <role> <text> [n]"))
case "menu": act(kAXShowMenuAction, one("menu <role> <text> [n]"))
case "focus": done(AXUIElementSetAttributeValue(one("focus <role> <text>"), kAXFocusedAttribute as CFString, kCFBooleanTrue), "focus")
case "set":
    guard args.count == 3 else { stop(2, "set <role> <text> <value>") }
    let value = args.removeLast(), element = one("set <role> <text> <value>")
    let typed: CFTypeRef = args[0] == kAXSliderRole ? (Double(value) ?? 0) as CFTypeRef : value as CFTypeRef
    done(AXUIElementSetAttributeValue(element, kAXValueAttribute as CFString, typed), "set \(args[0]) \(args[1])")
case "scroll":
    // scroll <window title> <0...1>: a lazy grid has no elements for what is outside the view.
    guard args.count == 2, let place = Double(args[1]) else { stop(2, "scroll <window title> <0...1>") }
    guard let bar = all(kAXScrollBarRole, "", in: [window(args[0])])
        .first(where: { words($0, kAXOrientationAttribute) == kAXVerticalOrientationValue }) else {
        stop(1, "the window \"\(args[0])\" does not scroll")
    }
    done(AXUIElementSetAttributeValue(bar, kAXValueAttribute as CFString, place as CFTypeRef), "scroll")
case "choose":
    // choose <n> <item>: the pop-up answers only when its menu closes, so its error says nothing.
    guard args.count == 2, let n = Int(args[0]) else { stop(2, "choose <n> <item>") }
    let popups = all(kAXPopUpButtonRole, "", in: surfaces())
    guard n < popups.count else { stop(1, "no pop-up \(n)") }
    let popup = popups[n]
    AXUIElementSetMessagingTimeout(popup, 0.5)
    AXUIElementPerformAction(popup, kAXPressAction as CFString)
    for _ in 0..<30 {
        if let item = all(kAXMenuItemRole, "=" + args[1], in: [popup]).first {
            done(AXUIElementPerformAction(item, kAXPressAction as CFString), "choose \(args[1])")
            exit(0)
        }
        usleep(100_000)
    }
    AXUIElementPerformAction(popup, kAXCancelAction as CFString)
    stop(1, "the pop-up \(args[0]) has no item \(args[1])")
case "events":
    // Whether macOS lets this process send the copy an Apple event, asked without its question.
    let target = NSAppleEventDescriptor(processIdentifier: pid)
    let permission = AEDeterminePermissionToAutomateTarget(target.aeDesc!, typeWildCard, typeWildCard, false)
    if permission == errAEEventNotPermitted { askAgain() }
    print("permission=\(permission)")
case "item": act(kAXPressAction, menuItem(args))
case "state":
    let item = menuItem(args)
    out(["enabled": get(item, kAXEnabledAttribute) as? Bool ?? false, "mark": words(item, kAXMenuItemMarkCharAttribute)])
case "windows":
    out(many(app, kAXWindowsAttribute).map { w -> [String: Any] in
        ["title": words(w, kAXTitleAttribute), "subrole": words(w, kAXSubroleAttribute), "frame": numbers(frame(w)),
         "minimized": get(w, kAXMinimizedAttribute) as? Bool ?? false, "main": get(w, kAXMainAttribute) as? Bool ?? false,
         "full": get(w, "AXFullScreen") as? Bool ?? false]
    })
case "close":
    guard let button = get(window(args.first ?? ""), kAXCloseButtonAttribute) else { stop(1, "no close button") }
    act(kAXPressAction, button as! AXUIElement)
case "raise": done(AXUIElementPerformAction(window(args.first ?? ""), kAXRaiseAction as CFString), "raise")
case "hide":
    // The copy goes behind the other apps, as with Command + H; `front` brings it back.
    done(AXUIElementSetAttributeValue(app, kAXHiddenAttribute as CFString, (args.first == "on") as CFBoolean), "hide")
case "minimize", "full":
    guard args.count == 2 else { stop(2, "\(command) <window> on|off") }
    let key = command == "full" ? "AXFullScreen" : kAXMinimizedAttribute
    done(AXUIElementSetAttributeValue(window(args[0]), key as CFString, (args[1] == "on") as CFBoolean), command)
case "place":
    guard args.count == 5, let x = Double(args[1]), let y = Double(args[2]), let w = Double(args[3]), let h = Double(args[4]) else {
        stop(2, "place <window> <x> <y> <w> <h>")
    }
    var point = CGPoint(x: x, y: y), size = CGSize(width: w, height: h)
    AXUIElementSetAttributeValue(window(args[0]), kAXPositionAttribute as CFString, AXValueCreate(.cgPoint, &point)!)
    done(AXUIElementSetAttributeValue(window(args[0]), kAXSizeAttribute as CFString, AXValueCreate(.cgSize, &size)!), "place")
case "front": done(AXUIElementSetAttributeValue(app, kAXFrontmostAttribute as CFString, kCFBooleanTrue), "front")
case "status":
    let mine = windowList([.optionAll]).filter { $0[kCGWindowOwnerPID as String] as? pid_t == pid }
    let screen = NSScreen.screens.first
    let safe = screen.map { s in CGRect(x: s.visibleFrame.minX, y: s.frame.height - s.visibleFrame.maxY, width: s.visibleFrame.width, height: s.visibleFrame.height) }
    out(["front": NSWorkspace.shared.frontmostApplication?.processIdentifier == pid,
         "secure_input": (session["kCGSSessionSecureInputPID"] as? Int ?? 0) == Int(pid), "idle": Int(idle()),
         "scale": Double(screen?.backingScaleFactor ?? 0), "visible": numbers(safe ?? .zero), "display": mainDisplay(), "desktop_level": Int(CGWindowLevelForKey(.desktopWindow)),
         "windows": mine.map { w -> [String: Any] in
             let b = CGRect(dictionaryRepresentation: w[kCGWindowBounds as String] as! CFDictionary) ?? .zero
             return ["id": w[kCGWindowNumber as String] as? Int ?? 0, "layer": w[kCGWindowLayer as String] as? Int ?? 0,
                     "title": w[kCGWindowName as String] as? String ?? "", "on": w[kCGWindowIsOnscreen as String] as? Bool ?? false,
                     "alpha": w[kCGWindowAlpha as String] as? Double ?? 0, "frame": numbers(b)]
         }])
case "extras", "extra":
    let read = { get(app, "AXExtrasMenuBar").map { many($0 as! AXUIElement, kAXChildrenAttribute) } ?? [] }
    var items = read()
    if items.isEmpty, showHiddenItems() {
        for _ in 0..<15 where items.isEmpty {
            usleep(100_000)
            items = read()
        }
    }
    if command == "extras" { out(items.map(facts)) } else {
        guard let item = items.first(where: { matches($0, "", args.first ?? "") }) else { stop(1, "no menu bar item") }
        act(kAXPressAction, item)
    }
case "key":
    // key <virtual key> [command|shift|option|control ...]
    guard let code = args.first.flatMap(CGKeyCode.init) else { stop(2, "key <code> [modifier ...]") }
    let named: [String: CGEventFlags] = ["command": .maskCommand, "shift": .maskShift, "option": .maskAlternate, "control": .maskControl]
    let flags = CGEventFlags(args.dropFirst().compactMap { named[$0] })
    for down in [true, false] {
        let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down)
        event?.flags = flags
        post(event)
    }
    out(["done": "key"])
case "type":
    for unit in Array((args.first ?? "").utf16) {
        for down in [true, false] {
            let event = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: down)
            event?.flags = []
            event?.keyboardSetUnicodeString(stringLength: 1, unicodeString: [unit])
            post(event)
        }
    }
    out(["done": "type"])
case "click":
    // click <window id> <x> <y> left|right: a point of the screen, for a window of the copy.
    guard args.count == 4, let id = Int64(args[0]), let x = Double(args[1]), let y = Double(args[2]) else {
        stop(2, "click <window id> <x> <y> left|right")
    }
    guard windowList([.optionOnScreenOnly]).contains(where: {
        $0[kCGWindowNumber as String] as? Int == Int(id) && $0[kCGWindowOwnerPID as String] as? pid_t == pid
    }) else { stop(6, "window \(id) is not the copy's") }
    let point = CGPoint(x: x, y: y), right = args[3] == "right"
    let front = windowList([.optionOnScreenOnly]).first {
        $0[kCGWindowLayer as String] as? Int == 0 && ($0[kCGWindowBounds as String] as? NSDictionary)
            .flatMap { CGRect(dictionaryRepresentation: $0) }?.contains(point) == true
    }
    // The second look sees a panel or an overlay above the windows' own layer.
    var under: AXUIElement?, owner: pid_t = 0
    AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(), Float(x), Float(y), &under)
    if let under { AXUIElementGetPid(under, &owner) }
    guard front?[kCGWindowNumber as String] as? Int == Int(id), owner == pid else {
        let over = front?[kCGWindowOwnerName as String] as? String ?? "no window"
        stop(6, "window \(id) is not on top at \(Int(x)), \(Int(y)): \(over) is, and pid \(owner) answers there")
    }
    let was = CGEvent(source: nil)?.location
    for type in right ? [CGEventType.rightMouseDown, .rightMouseUp] : [.leftMouseDown, .leftMouseUp] {
        let event = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: point, mouseButton: right ? .right : .left)
        event?.setIntegerValueField(.mouseEventClickState, value: 1)
        event?.post(tap: .cghidEventTap)
        usleep(40_000)
    }
    if let was { CGWarpMouseCursorPosition(was) }
    out(["done": "click"])
case "hear":
    // What the copy asks VoiceOver to say during <seconds>.
    guard let seconds = args.first.flatMap(Double.init) else { stop(2, "hear <seconds>") }
    final class Heard { var words: [String] = [] }
    let heard = Heard()
    var observer: AXObserver?
    AXObserverCreateWithInfoCallback(pid, { _, _, _, info, context in
        if let said = (info as NSDictionary)["AXAnnouncementKey"] as? String {
            Unmanaged<Heard>.fromOpaque(context!).takeUnretainedValue().words.append(said)
        }
    }, &observer)
    guard let observer else { stop(1, "no observer") }
    let context = Unmanaged.passUnretained(heard).toOpaque()
    for element in [app] + many(app, kAXWindowsAttribute) {
        AXObserverAddNotification(observer, element, kAXAnnouncementRequestedNotification as CFString, context)
    }
    CFRunLoopAddSource(CFRunLoopGetCurrent(), AXObserverGetRunLoopSource(observer), .defaultMode)
    print("ready"); fflush(stdout)
    CFRunLoopRunInMode(.defaultMode, seconds, false)
    out(heard.words)
default: stop(2, "unknown command \(command)")
}
