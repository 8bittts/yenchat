import Foundation
import SwiftUI

extension YEN {
    struct ChildExitedMessage {
        enum Level {
            case success, error
        }
        let text: String
        let level: Level

        init(exitCode: UInt32, milliseconds: UInt64, threshold abnormalCommandExitRuntime: Duration) {
            var level: Level
            switch Int(exitCode) {
            case Int(EXIT_SUCCESS):
                level = .success
            default:
                level = .error
            }
            // See: Surface.zig/childExited
            // If our runtime was below some threshold then we assume that this
            // was an abnormal exit and we show an error message.
            if abnormalCommandExitRuntime >= .milliseconds(milliseconds) {
                level = .error
                let measure = Measurement.init(value: Double(milliseconds), unit: UnitDuration.milliseconds)
                let formatter = MeasurementFormatter()
                if milliseconds > 1000 {
                    formatter.unitOptions = .naturalScale
                } else {
                    formatter.unitOptions = .providedUnit
                }
                formatter.locale = .init(identifier: "en_US")
                text = "Process exited after **`\(formatter.string(from: measure))`**. Press any key to close the terminal."
            } else {
                text = "Process exited. Press any key to close the terminal."
            }
            self.level = level
        }
    }
}
