// swift-tools-version: 6.0
// The verified framework and generated version exist only in the isolated test package.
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
            dependencies: ["YenVT", "GhosttyVt", "YenVTTestSupport", "YenVTPTY"],
            path: "Tests/YenVTTests"
        ),
        .binaryTarget(name: "GhosttyVt", path: "GhosttyVt.xcframework"),
    ],
    swiftLanguageModes: [.v6]
)
