// Run each of YEN's Shortcuts actions once and check what it did, with no
// person in the Shortcuts app. AppIntentsTesting sends an intent through
// macOS's own runner, the path that Shortcuts uses.
//
// Run it in a disposable macOS guest, beside a running YEN with
// `macos-shortcuts = allow` in config.yen. macOS answers only when:
// - Automation Mode is on. This tool does not turn it on, and `automationmodetool
//   enable-automationmode-without-authentication` only drops the password that
//   turning it on needs. So no run has passed yet.
// - this tool is signed by the same team as the app.
// It opens and closes terminals, so never point it at a YEN that you use.
//
// Usage: check-app-intents <bundle identifier> <empty folder>
// Prints one line per action and per refusal, then RAN|app-intents|actions=<n>
// of=<n> refused=<n>. Exits 1 when one of them failed.
//
// Build it into <dir>, then copy the 2 files to the guest:
//   P=$(xcrun --sdk macosx --show-sdk-platform-path)/Developer/Library/Frameworks
//   xcrun swiftc -F "$P" -framework AppIntentsTesting -Xlinker -rpath -Xlinker \
//     @executable_path -o <dir>/check-app-intents scripts/manual/40-check-app-intents.swift
//   ditto "$P/AppIntentsTesting.framework" <dir>/AppIntentsTesting.framework
//   source scripts/lib/signing-constants.sh
//   codesign --force --sign "$SIGNING_IDENTITY" --options runtime --timestamp=none \
//     <dir>/check-app-intents
import AppIntentsTesting
import Foundation

struct Failed: Error, CustomStringConvertible {
    let description: String
    init(_ text: String) { description = text }
}

guard CommandLine.arguments.count == 3 else {
    print("Usage: check-app-intents <bundle identifier> <empty folder>")
    exit(2)
}
let app = IntentDefinitions(bundleIdentifier: CommandLine.arguments[1])
let folder = URL(fileURLWithPath: CommandLine.arguments[2])
let log = folder.appending(path: "received")
let terminals = app.entities["TerminalEntity"]

/// Records what the pane receives, with mouse and focus reports on.
let receiver = """
exec >/dev/tty </dev/tty
stty raw -echo
printf '\\033[?1003h\\033[?1006h\\033[?1004hYEN-INTENTS-READY'
exec cat >> '\(log.path)'
"""

func received() -> String {
    (try? Data(contentsOf: log)).map { String(decoding: $0, as: UTF8.self) } ?? ""
}

/// The text that the pane got while the action ran and in the 5 s after it.
func expect(_ text: String, after action: () async throws -> Void) async throws {
    let before = received().count
    try await action()
    for _ in 0..<50 {
        if received().dropFirst(before).contains(text) { return }
        try await Task.sleep(for: .milliseconds(100))
    }
    throw Failed("the pane did not get \(text.debugDescription), it got \(String(received().dropFirst(before)).debugDescription)")
}

func ids() async throws -> Set<String> {
    Set(try await terminals.allEntities().map(\.identifier.instanceIdentifier))
}

func expectTerminals(_ change: Int, after action: () async throws -> Void) async throws {
    let before = try await ids().count
    try await action()
    var now = before
    for _ in 0..<50 {
        now = try await ids().count
        if now == before + change { return }
        try await Task.sleep(for: .milliseconds(100))
    }
    throw Failed("\(before) terminals became \(now), not \(before + change)")
}

func newTerminal(_ location: String, command: String) async throws -> AnyAppEntity {
    let entity: AnyAppEntity = try await app.intents["NewTerminalIntent"].makeIntent(
        location: app.enums["NewTerminalLocation"].makeCase(location),
        command: command, env: ["YEN_INTENTS=1"]
    ).run().value
    return entity
}

func command(_ action: String, for terminal: AnyAppEntity) -> AnyAppEntity {
    app.entities["CommandEntity"].makeReference(
        identifier: "\(terminal.identifier.instanceIdentifier):\(action)")
}

func perform(_ intent: String, _ action: String, on terminal: AnyAppEntity) async throws {
    let done: Bool = try await app.intents[intent].makeIntent(
        terminal: terminal, command: command(action, for: terminal)
    ).run().value
    if !done { throw Failed("\(action) answered false") }
}

var target: AnyAppEntity?
func pane() throws -> AnyAppEntity {
    guard let target else { throw Failed("there is no terminal, because New Terminal failed") }
    return target
}

let noMods: [AnyAppEnum] = []
let press = app.enums["MouseState"].makeCase("press")

let actions: [(String, () async throws -> Void)] = [
    ("NewTerminalIntent", {
        let script = folder.appending(path: "receiver.sh")
        try receiver.write(to: script, atomically: true, encoding: .utf8)
        try await expectTerminals(1) {
            target = try await newTerminal("window", command: "/bin/sh '\(script.path)'")
        }
    }),
    ("GetTerminalDetailsIntent", {
        let details = app.intents["GetTerminalDetailsIntent"].makeIntent(
            detail: app.enums["TerminalDetail"].makeCase("visibleText"), terminal: try pane())
        for _ in 0..<50 {
            let text: String? = try await details.run().value
            if text?.contains("YEN-INTENTS-READY") == true { return }
            try await Task.sleep(for: .milliseconds(100))
        }
        throw Failed("the visible text has no YEN-INTENTS-READY")
    }),
    ("InputTextIntent", {
        try await expect("typed by an intent") {
            try await app.intents["InputTextIntent"].makeIntent(
                text: "typed by an intent", terminal: try pane()).run()
        }
    }),
    ("KeyEventIntent", {
        try await expect("\u{1B}") {
            try await app.intents["KeyEventIntent"].makeIntent(
                key: app.enums["Key"].makeCase("escape"), mods: noMods,
                action: app.enums["Action"].makeCase("press"), terminal: try pane()).run()
        }
    }),
    ("MousePosIntent", {
        try await expect("\u{1B}[<35;") {
            try await app.intents["MousePosIntent"].makeIntent(
                x: 90.0, y: 90.0, mods: noMods, terminal: try pane()).run()
        }
    }),
    ("MouseButtonIntent", {
        try await expect("\u{1B}[<0;") {
            try await app.intents["MouseButtonIntent"].makeIntent(
                button: app.enums["MouseButton"].makeCase("left"), action: press,
                mods: noMods, terminal: try pane()).run()
        }
    }),
    ("MouseScrollIntent", {
        try await expect("\u{1B}[<64;") {
            try await app.intents["MouseScrollIntent"].makeIntent(
                x: 0.0, y: 3.0, precision: false,
                momentum: app.enums["Momentum"].makeCase("0"), terminal: try pane()).run()
        }
    }),
    ("FocusTerminalIntent", {
        _ = try await newTerminal("tab", command: "sleep 60")
        try await expect("\u{1B}[I") {
            try await app.intents["FocusTerminalIntent"].makeIntent(terminal: try pane()).run()
        }
    }),
    ("CommandPaletteIntent", {
        try await expectTerminals(1) {
            try await perform("CommandPaletteIntent", "new_split:right", on: try pane())
        }
    }),
    ("KeybindIntent", {
        try await expectTerminals(1) {
            try await perform("KeybindIntent", "new_split:down", on: try pane())
        }
    }),
    ("QuickTerminalIntent", {
        let shown: [AnyAppEntity] = try await app.intents["QuickTerminalIntent"].makeIntent().run().value
        guard let first = shown.first else { throw Failed("it returned no terminal") }
        let kind: AnyAppEnum = try first.kind
        if kind.rawValue != "quick" { throw Failed("its terminal has the kind \(kind.rawValue)") }
    }),
    ("CloseTerminalIntent", {
        let closed = try pane()
        try await expectTerminals(-1) {
            try await app.intents["CloseTerminalIntent"].makeIntent(terminal: closed).run()
        }
        if try await ids().contains(closed.identifier.instanceIdentifier) {
            throw Failed("another terminal closed")
        }
    }),
]

var passed = 0
for (name, action) in actions {
    do {
        try await action()
        passed += 1
        print("PASS \(name)")
    } catch {
        print("FAIL \(name): \(error)")
    }
}

// `perform action` takes only the palette's commands: a blocked one and a free one are refused.
var refused = 0
let blocked = ["show-config", "text:not allowlisted"]
let other = try? await newTerminal("window", command: "sleep 60")
for action in blocked {
    guard let other else {
        print("FAIL refusal of \(action): there is no terminal to try it on")
        continue
    }
    do {
        try await perform("KeybindIntent", action, on: other)
        print("FAIL refusal of \(action): YEN ran it")
    } catch {
        refused += 1
        print("PASS refusal of \(action): \(error)")
    }
}
print("RAN|app-intents|actions=\(passed) of=\(actions.count) refused=\(refused)")
exit(passed == actions.count && refused == blocked.count ? 0 : 1)
