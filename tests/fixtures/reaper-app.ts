export const reaperApp = `
enum YEN {
    struct SurfaceConfiguration {
        var environmentVariables: [String: String] = [:]
        var command: String?
    }
    final class App { let paneFactory: PaneFactory? = PaneFactory() }
    struct PaneFactory {
        func make(_ config: SurfaceConfiguration?, uuid: UUID) -> SurfaceView { SurfaceView(id: uuid) }
    }
    struct SurfaceView { let id: UUID }
}
`;
