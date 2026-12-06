// swift-tools-version: 5.9
// Throwaway pane on the released libghostty-vt XCFramework.
// Evidence only: nothing in the app imports this package.
import PackageDescription

let package = Package(
    name: "pane",
    platforms: [.macOS(.v14)],
    targets: [
        .target(name: "PanePTY", path: "Sources/PanePTY"),
        .executableTarget(
            name: "pane",
            dependencies: ["GhosttyVt", "PanePTY"],
            path: "Sources/Pane"
        ),
        // The verified release XCFramework, linked into the build copy by
        // scripts/rebuild/91-pane-run.ts. It is never committed.
        .binaryTarget(name: "GhosttyVt", path: "GhosttyVt.xcframework"),
    ]
)
