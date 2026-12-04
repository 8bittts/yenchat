import Observation
@testable import YEN

/// Reads settings the way a SwiftUI body does, then records whether the model
/// said one of them changed.
///
/// A pane redraws only when the model tells it to, so a setting that is stored
/// outside the model, or derived from one that is, needs this proof.
@MainActor
final class SettingsObservationProbe {
    private final class Flag: @unchecked Sendable {
        var raised = false
    }

    private let flag = Flag()

    init(reading read: () -> Void) {
        let flag = flag
        withObservationTracking(read) {
            flag.raised = true
        }
    }

    /// True once the model has reported a change to anything `read` touched.
    var wasTold: Bool { flag.raised }
}
