/// The files that one loaded configuration names. Its panes share what they hold.
@MainActor
final class PaneFiles {
    private var pictures: [[UInt8]: Task<BackgroundImage, any Error>] = [:]
    private var shaders: (files: [CustomShaders.File], text: Task<[String], any Error>)?

    nonisolated init() {}

    func picture(_ path: [UInt8]) async throws -> BackgroundImage {
        let load = pictures[path] ?? Task { try await BackgroundImage.load(path) }
        pictures[path] = load
        return try await load.value
    }

    func shaders(_ files: [CustomShaders.File]) async throws -> [String] {
        let load = shaders?.files == files ? shaders?.text : nil
        let text = load ?? Task { try await CustomShaders.load(files) }
        shaders = (files, text)
        return try await text.value
    }
}

/// What a pane last asked for. As in the engine, a reload reads a file again only when its name changed.
struct HostEffects {
    var path: [UInt8]?
    var picture: BackgroundImage?
    var files: [CustomShaders.File] = []
    var loads: (picture: Task<Void, Never>?, shaders: Task<Void, Never>?)
}

extension HostPane {
    /// `start` calls this again, because a file that arrives before there is a view would be lost.
    func applyEffects() {
        guard content != nil else { return }
        let values = settings.resolved(scheme).values, shared = settings.files
        if values.backgroundImage?.bytes != effects.path {
            effects.path = values.backgroundImage?.bytes
            effects.loads.picture?.cancel()
            if let path = effects.path {
                effects.loads.picture = load({ try await shared.picture(path) }) { $0.effects.picture = $1 }
            } else {
                effects.picture = nil
            }
        }
        let files = values.customShader.items.map { CustomShaders.File(path: $0.bytes, optional: $0.optional) }
        if files != effects.files {
            effects.files = files
            effects.loads.shaders?.cancel()
            content?.setShaders([], animation: values.customShaderAnimation)
            if !files.isEmpty {
                effects.loads.shaders = load({ try await shared.shaders(files) }) {
                    $0.content?.setShaders($1, animation: values.customShaderAnimation)
                }
            }
        }
        showEffects()
    }

    /// A pane that asked for something else meanwhile takes nothing. After an error the engine keeps the old
    /// picture and runs no shader.
    private func load<Value: Sendable>(_ read: @escaping @Sendable () async throws -> Value,
                                       _ take: @escaping @MainActor (HostPane, Value) -> Void) -> Task<Void, Never> {
        Task { [weak self] in
            let result: Result<Value, any Error>
            do { result = .success(try await read()) } catch { result = .failure(error) }
            guard let self, !Task.isCancelled else { return }
            attempt { take(self, try result.get()) }
            showEffects()
        }
    }

    private func showEffects() {
        guard let content else { return }
        let values = settings.resolved(scheme).values
        let picture = effects.picture.map {
            BackgroundImage.Placement(image: $0, opacity: values.backgroundImageOpacity,
                                      position: values.backgroundImagePosition, fit: values.backgroundImageFit,
                                      repeats: values.backgroundImageRepeat)
        }
        if content.paint.picture != picture { content.paint.picture = picture }
        if !content.effects.shaders.isEmpty {
            content.setShaders(content.effects.shaders, animation: values.customShaderAnimation)
        }
    }
}
