extension YEN {
    /// Possible errors from internal YEN calls.
    enum Error: Swift.Error, CustomLocalizedStringResourceConvertible {
        case apiFailed

        var localizedStringResource: LocalizedStringResource {
            switch self {
            case .apiFailed: return "libyen API call failed"
            }
        }
    }
}
