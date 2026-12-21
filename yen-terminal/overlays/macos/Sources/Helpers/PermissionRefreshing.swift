#if os(macOS)

/// Holds the Dictation permission rows that Settings shows. macOS is read only
/// in `refreshPermissions()`, so a view that renders the rows asks nothing.
@MainActor
protocol PermissionRefreshing: AnyObject {
    var dictationPermissionRows: [DictationPermissionRow] { get set }
}

extension PermissionRefreshing {
    func refreshPermissions() {
        let rows = DictationPermissionMenuPolicy.livePermissionRows()
        if dictationPermissionRows != rows {
            dictationPermissionRows = rows
        }
    }
}

#endif // os(macOS)
