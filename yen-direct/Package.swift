// swift-tools-version: 6.0
// The smallest app on the direct backend: one window, one yen-vt pane, only
// the released libghostty-vt (`_docs/16-rebuild.md` → Direct pane app). It is
// evidence for the Phase 4 exit decision, not YEN, and ports no product
// feature. scripts/rebuild/78-direct-app.ts stages this package beside a
// scratch copy of ../yen-vt with the verified release linked in, builds it
// and assembles the bundle from bundle/Info.plist.
import PackageDescription

let package = Package(
    name: "yen-direct",
    platforms: [.macOS("27.0")],
    dependencies: [
        .package(path: "../yen-vt"),
    ],
    targets: [
        .executableTarget(
            name: "YenDirect",
            dependencies: [.product(name: "YenVT", package: "yen-vt")],
            path: "Sources/YenDirect"
        ),
    ],
    swiftLanguageModes: [.v6]
)
