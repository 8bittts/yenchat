import SwiftUI

extension YEN {
    struct Action {}
}

extension YEN.Action {
    struct ColorChange {
        let kind: Kind
        let color: Color

        enum Kind {
            case foreground
            case background
            case cursor
            case palette(index: UInt8)
        }
    }

    struct MoveTab {
        let amount: Int
    }

    struct OpenURL {
        /// Where the URL came from. `unknown` and `osc8` may come from
        /// terminal output and must be opened through ``UntrustedURL``.
        enum Kind {
            /// May be a plain path, such as `~/notes.txt`, instead of a URL.
            case unknown
            case text
            case html
            case osc8
        }

        let kind: Kind
        let url: String
    }

    struct ProgressReport {
        enum State {
            case remove
            case set
            case error
            case indeterminate
            case pause
        }

        let state: State
        let progress: UInt8?
    }

    struct Scrollbar {
        let total: UInt64
        let offset: UInt64
        let len: UInt64
    }

    struct StartSearch {
        let needle: String
    }

    enum PromptTitle {
        case surface
        case tab
    }

    enum KeyTable {
        case activate(name: String)
        case deactivate
        case deactivateAll
    }
}
