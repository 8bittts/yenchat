extension CLISystem {
    /// Shows a long text through `$YEN_PAGER`, `$PAGER` or `less` on a terminal. An empty variable turns that off.
    func page(_ bytes: [UInt8], paging: Bool) {
        let command = environment["YEN_PAGER"] ?? environment["PAGER"] ?? "less"
        let shown = paging && isTerminal(output) && !command.isEmpty
            && (try? CLIProcess(self).run([command], as: .reader(bytes, showsOutput: true))) != nil
        if !shown { write(bytes) }
    }
}
