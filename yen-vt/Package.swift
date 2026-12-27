// swift-tools-version: 6.0
// The verified framework of the terminal and the generated version exist only in the isolated test package.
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
            dependencies: ["GhosttyVt", "YenShader", "YenVTPTY"],
            path: "Sources/YenVT",
            linkerSettings: [.linkedLibrary("c++")]
        ),
        // shm_open is variadic, so the Kitty shared memory tests reach it in C.
        .target(name: "YenVTTestSupport", path: "Tests/YenVTTestSupport"),
        .testTarget(
            name: "YenVTTests",
            dependencies: ["YenVT", "GhosttyVt", "YenShader", "YenVTTestSupport", "YenVTPTY"],
            path: "Tests/YenVTTests"
        ),
        .binaryTarget(name: "GhosttyVt", path: "GhosttyVt.xcframework"),
        // Built by scripts/rebuild/141-shader-library.ts.
        .binaryTarget(name: "YenShader", path: "YenShader.xcframework"),
    ],
    swiftLanguageModes: [.v6]
)
