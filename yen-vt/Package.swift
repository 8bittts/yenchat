// swift-tools-version: 6.0
// One terminal pane on the released libghostty-vt XCFramework, wired as the
// library's guides describe (`_docs/16-rebuild.md` → Direct VT pane).
// The framework is never committed: scripts/rebuild/93-vt-pane-run.ts
// verifies the pinned release in yen-vt/vt-inputs.json and links it into a
// scratch copy of this package as GhosttyVt.xcframework.
import PackageDescription

let package = Package(
    name: "yen-vt",
    platforms: [.macOS("27.0")],
    products: [
        .library(name: "YenVT", targets: ["YenVT"]),
    ],
    targets: [
        .target(name: "YenVTPTY", path: "Sources/YenVTPTY"),
        .target(
            name: "YenVT",
            dependencies: ["GhosttyVt", "YenVTPTY"],
            path: "Sources/YenVT"
        ),
        // shm_open is variadic, so the Kitty shared memory tests reach it in C.
        .target(name: "YenVTTestSupport", path: "Tests/YenVTTestSupport"),
        .testTarget(
            name: "YenVTTests",
            dependencies: ["YenVT", "GhosttyVt", "YenVTTestSupport"],
            path: "Tests/YenVTTests"
        ),
        .binaryTarget(name: "GhosttyVt", path: "GhosttyVt.xcframework"),
    ],
    swiftLanguageModes: [.v6]
)
