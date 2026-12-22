import AppKit
import Foundation
import SwiftUI
import Testing
@testable import YEN

struct SessionStateTests {
    private let studio = RemotePaneIdentity(displayName: "Studio", sshTarget: "studio.example.invalid", sessionID: UUID())!
    private let mini = RemotePaneIdentity(displayName: "Mini", sshTarget: "mini.example.invalid", sessionID: UUID())!
    private let air = RemotePaneIdentity(displayName: "Air", sshTarget: "air.example.invalid", sessionID: UUID())!

    @Test func aTabShowsWhatAllItsPanesDo() {
        let tabs: [(panes: [PaneSessionState], shown: TabSessionState?)] = [
            ([], nil),
            ([.local], nil),
            ([.live, .live], .live),
            // A mixed tab does not keep running as a whole.
            ([.live, .local], nil),
            // 1 remote pane makes the tab remote, and each Mac is named once, in tree order.
            ([.local, .remote(studio)], .remote(hosts: ["Studio"])),
            ([.live, .remote(studio), .remote(mini), .remote(studio)], .remote(hosts: ["Studio", "Mini"])),
            // 1 reconnecting pane wins, and only the Macs it waits for are named.
            ([.live, .reconnecting(studio), .remote(mini)], .reconnecting(hosts: ["Studio"])),
            ([.reconnecting(studio), .remote(mini), .reconnecting(air), .reconnecting(studio)], .reconnecting(hosts: ["Studio", "Air"])),
        ]
        for (panes, shown) in tabs {
            #expect(TabSessionState.of(panes) == shown)
        }
    }

    @Test func eachStateHasItsOwnSymbolAndALabel() {
        let states: [(state: TabSessionState, label: String)] = [
            (.live, "Live session: keeps running when YEN quits"),
            (.remote(hosts: ["Studio"]), "Remote session on Studio"),
            (.remote(hosts: ["Studio", "Mini"]), "Remote sessions on Studio and Mini"),
            (.remote(hosts: ["Studio", "Mini", "Air"]), "Remote sessions on Studio, Mini and Air"),
            (.reconnecting(hosts: ["Studio"]), "Reconnecting to Studio"),
            (.reconnecting(hosts: ["Studio", "Mini", "Air"]), "Reconnecting to Studio, Mini and Air"),
        ]
        for (state, label) in states {
            #expect(state.label == label)
            #expect(NSImage(systemSymbolName: state.symbolName, accessibilityDescription: nil) != nil, "\(state.symbolName)")
        }
        // The shape is the cue that does not need color.
        #expect(Set(states.map(\.state.symbolName)).count == 3)
    }

    /// The environment of a new pane, created as the app creates it.
    @discardableResult
    private func create(_ paneID: UUID, command: String? = nil, remote: RemotePaneIdentity? = nil, enabled: Bool = true) -> [String: String] {
        var config = remote.map(RemoteContractFixtures.markedConfig) ?? YEN.SurfaceConfiguration()
        config.command = command
        RemoteContractFixtures.withCLI {
            PersistentSessions.prepare(
                &config, paneID: paneID, enabled: enabled, zmxAvailable: true,
                socketDirectory: "/tmp/yss-none", resolveBinary: { _, _ in nil }, recordOwner: { _, _ in }
            )
        }
        return config.environmentVariables
    }

    @Test func paneStatesComeFromTheRecordsMadeAtCreation() {
        let live = UUID(), ephemeral = UUID(), remote = UUID()
        create(live)
        create(ephemeral, command: "/bin/echo")
        create(remote, remote: studio)

        #expect(PaneSessionState.of(paneID: live) == .live)
        #expect(PaneSessionState.of(paneID: ephemeral) == .local)
        #expect(PaneSessionState.of(paneID: remote) == .remote(studio))

        // Created again as an ordinary pane, the same UUID is no longer live.
        create(live, enabled: false)
        #expect(PaneSessionState.of(paneID: live) == .local)
    }

    @Test @MainActor func aSidebarRowReadsTheStateAloud() {
        let window = NSWindow()
        let item = TabSidebarItem(
            id: ObjectIdentifier(window), window: window, title: "Studio · ~", shortcut: "1",
            color: .none, isSelected: true, cwdSummary: nil, gitSummary: nil,
            statusSummary: nil, statusTone: .neutral, sessionState: .remote(hosts: ["Studio"])
        )
        let descriptor = TabSidebarRowAccessibilityDescriptor(tab: item, isEditingTitle: false)
        #expect(descriptor.label == "Studio · ~, Remote session on Studio, Command 1")
    }

    // MARK: Reconnecting

    private func report(_ state: YEN.Action.ProgressReport.State, _ progress: UInt8?) -> YEN.Action.ProgressReport {
        YEN.Action.ProgressReport(state: state, progress: progress)
    }

    /// The other Mac's CLI marks a lost link with a report paused at 0%. Any
    /// other report belongs to the program in the pane.
    @Test func onlyARemotePaneWithTheCLIsReportIsReconnecting() {
        let remote = UUID(), local = UUID()
        // The app asks the pane's CLI for the mark; a local pane gets nothing.
        #expect(create(remote, remote: studio)[RemotePanes.reconnectMarkEnvironmentKey] == "1")
        #expect(create(local, enabled: false)[RemotePanes.reconnectMarkEnvironmentKey] == nil)

        #expect(PaneSessionState.of(paneID: remote, report: report(.pause, 0)) == .reconnecting(studio))
        #expect(PaneSessionState.of(paneID: local, report: report(.pause, 0)) == .local)
        for other in [nil, report(.pause, nil), report(.pause, 1), report(.pause, 100), report(.indeterminate, nil),
                      report(.set, 0), report(.error, 0), report(.remove, nil)] {
            #expect(PaneSessionState.of(paneID: remote, report: other) == .remote(studio))
        }
    }

    @Test func theSidebarShowsTheReconnectingStateNotAPausedTask() {
        #expect(TabSidebarController.terminalStatusSignal(for: report(.pause, 0), isRemote: true) == nil)
        #expect(TabSidebarController.terminalStatusSignal(for: report(.pause, 0), isRemote: false)?.summary == "Task paused")
        #expect(TabSidebarController.terminalStatusSignal(for: report(.pause, 40), isRemote: true)?.summary == "Task paused")
    }
}
