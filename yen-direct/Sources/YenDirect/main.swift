// Start: compare the library version this app compiled against with the
// version the linked library reports, before AppKit starts and before any
// window, and stop with a message and exit status 3 on a difference
// (the stability page's rule, the OFD-version.app-start row). Then run one
// window with one pane, or the self-test the guest run drives.
import AppKit
import YenVT

/// Exit status of a refused start; scripts/rebuild/lib/direct-app.ts expects it.
let versionMismatchExit: Int32 = 3

let header = VTLibrary.headerVersion
let linked = VTLibrary.linkedVersion
guard header == linked else {
    let line = "yen-direct: refusing to start: compiled against libghostty-vt \(header), the linked library is \(linked)\n"
    FileHandle.standardError.write(Data(line.utf8))
    exit(versionMismatchExit)
}

let arguments = CommandLine.arguments
let selfTestReport: String? = arguments.firstIndex(of: "--self-test").flatMap { i in
    i + 1 < arguments.count ? arguments[i + 1] : nil
}

let app = NSApplication.shared
let delegate = AppDelegate(selfTestReport: selfTestReport)
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
