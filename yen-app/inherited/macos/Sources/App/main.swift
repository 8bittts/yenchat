import AppKit
import Cocoa
#if DEBUG && YEN_VT_DEBUG
import YenVT
#endif

// Initialize YEN global state. We do this once right away because the
// CLI APIs require it and it lets us ensure it is done immediately for the
// rest of the app.
let arguments = CommandLine.arguments
var engineArguments: [UnsafeMutablePointer<CChar>?] = []
var index = 0
while index < arguments.count {
    let argument = arguments[index]
    if argument == "-e" || argument == "--" {
        engineArguments.append(contentsOf: (index..<arguments.count).map { CommandLine.unsafeArgv[$0] })
        break
    }
    // Foundation consumes single-dash defaults and leaves the original argv available to AppKit.
    if argument.hasPrefix("-com.yenchat.yen."), argument != "-com.yenchat.yen.",
       index + 1 < arguments.count, !arguments[index + 1].hasPrefix("-"),
       !arguments[index + 1].hasPrefix("+") {
        index += 2
        continue
    }
    engineArguments.append(CommandLine.unsafeArgv[index])
    index += 1
}
#if DEBUG && YEN_VT_DEBUG
if let status = CLIAction.run(CLISystem(
    arguments: engineArguments.dropFirst().compactMap { $0.map { String(cString: $0) } },
    version: Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "", channel: .stable)) {
    exit(status)
}
#endif
let engineCount = engineArguments.count
engineArguments.append(nil)
// The engine retains argv for configuration reloads. AppKit receives the original argv.
let engineArgv = UnsafeMutablePointer<UnsafeMutablePointer<CChar>?>.allocate(capacity: engineArguments.count)
engineArgv.initialize(from: engineArguments, count: engineArguments.count)
if !YEN.initialize(count: engineCount, arguments: engineArgv) {
    YEN.logger.critical("yen_init failed")

    // We also write to stderr if this is executed from the CLI or zig run
    switch YEN.launchSource {
    case .cli, .zig_run:
        let stderrHandle = FileHandle.standardError
        stderrHandle.write(
            "YEN failed to initialize! If you're executing YEN from the command line\n" +
            "then this is usually because an invalid action or multiple actions were specified.\n" +
            "Actions start with the `+` character.\n\n" +
            "View all available actions by running `yen +help`.\n")
        exit(1)

    case .app:
        // For the app we exit immediately. We should handle this case more
        // gracefully in the future.
        exit(1)
    }
}

// This will run the CLI action and exit if one was specified. A CLI
// action is a command starting with a `+`, such as `yen +boo`.
YEN.runCLIAction()

_ = NSApplicationMain(CommandLine.argc, CommandLine.unsafeArgv)
