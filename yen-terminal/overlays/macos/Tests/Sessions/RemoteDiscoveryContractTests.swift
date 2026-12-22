import Foundation
import Testing
@testable import YEN

// Tailscale discovery, for what TailscaleDiscoveryTests leaves open
// (_docs/01-architecture.md -> Remote attach).

/// What `tailscale status --json` prints on a connected Mac with MagicDNS on,
/// with every top-level key of the real output. Names, keys and addresses are invented.
private func statusJSON(_ peers: [String]) -> String {
    """
    {
      "Version": "1.104.7-t0000000-g0000000", "TUN": true, "BackendState": "Running",
      "HaveNodeKey": true, "AuthURL": "", "TailscaleIPs": ["100.64.0.1", "fd7a:115c:a1e0::1"],
      "Self": {
        "ID": "nStudio", "PublicKey": "nodekey:nStudio", "HostName": "studio",
        "DNSName": "studio.example-tailnet.ts.net.", "OS": "macOS", "UserID": 4242,
        "TailscaleIPs": ["100.64.0.1", "fd7a:115c:a1e0::1"], "Online": true,
        "PeerAPIURL": ["http://100.64.0.1:60125"], "Capabilities": ["https://tailscale.com/cap/file-sharing"],
        "CapMap": {"https://tailscale.com/cap/file-sharing": null}, "InNetworkMap": true
      },
      "Health": ["Some health warning text"],
      "MagicDNSSuffix": "example-tailnet.ts.net",
      "CurrentTailnet": {"Name": "dev@example.com", "MagicDNSSuffix": "example-tailnet.ts.net", "MagicDNSEnabled": true},
      "CertDomains": ["studio.example-tailnet.ts.net"],
      "Peer": {\(peers.joined(separator: ","))},
      "User": {"4242": {"ID": 4242, "LoginName": "dev@example.com", "DisplayName": "Dev", "ProfilePicURL": ""}},
      "ClientVersion": {"RunningLatest": true},
      "ExtraRecords": null
    }
    """
}

/// 1 peer with every key a Mac has in the real output. `api` is the value of
/// `PeerAPIURL`, or nil for a peer without that key.
private func peerJSON(
    _ name: String, hostName: String? = nil, ips: [String], online: Bool = true, api: String? = #"["http://100.64.0.250:60123"]"#
) -> String {
    let addresses = ips.map { "\"\($0)\"" }.joined(separator: ", ")
    let peerAPI = api.map { "\"PeerAPIURL\": \($0), " } ?? ""
    return """
    "nodekey:\(name)": {
      "ID": "n-\(name)", "PublicKey": "nodekey:\(name)", "HostName": "\(hostName ?? name)",
      "DNSName": "\(name).example-tailnet.ts.net.", "OS": "macOS", "UserID": 4242,
      "TailscaleIPs": [\(addresses)],
      "AllowedIPs": ["100.64.0.250/32"], "Addrs": null, "CurAddr": "", "Relay": "sfo", "PeerRelay": "",
      "RxBytes": 0, "TxBytes": 0, "Created": "2026-10-01T00:00:00Z", "LastWrite": "0001-01-01T00:00:00Z",
      "LastSeen": "2026-11-20T00:00:00Z", "LastHandshake": "0001-01-01T00:00:00Z",
      "Online": \(online), "ExitNode": false, "ExitNodeOption": false, "Active": false,
      \(peerAPI)"InNetworkMap": true, "InMagicSock": true, "InEngine": false,
      "TaildropTarget": 1, "NoFileSharingReason": "", "Capabilities": [], "KeyExpiry": "2027-05-01T00:00:00Z"
    }
    """
}

struct RemoteDiscoveryContractTests {
    @Test func aLabelIsAtMost63CharactersAndFallsBackToTheTailnetName() {
        let json = statusJSON([
            peerJSON("long", hostName: String(repeating: "w", count: 100), ips: ["100.64.0.2"]),
            peerJSON("mini", hostName: "", ips: ["100.64.0.3"]),
        ])
        // Reached by address, an unnamed Mac still reads as its tailnet name.
        #expect(TailscaleDiscovery.parseStatus(Data(json.utf8), usableNames: []) == .running(peers: [
            TailscalePeer(id: "n-mini", displayName: "mini", sshTarget: "100.64.0.3", isOnline: true),
            TailscalePeer(id: "n-long", displayName: String(repeating: "w", count: 63), sshTarget: "100.64.0.2", isOnline: true),
        ]))
    }

    @Test func aTailscaleCLIThatHangsIsUnavailable() async throws {
        // It answers in the end, so a deadline that does not count shows its answer.
        let status = try await RemoteContractFixtures.withScript(#"sleep 4; echo '{"BackendState": "Stopped"}'"#) {
            await TailscaleDiscovery.status(
                environment: [TailscaleDiscovery.binaryEnvironmentKey: $0, "PATH": "/usr/bin:/bin"], timeout: .milliseconds(300)
            )
        }
        #expect(status == .unavailable)
    }
}

/// A node another app embeds (tsnet) reports the user's own macOS and user, but
/// it never has peer API addresses, online or not, and it runs no ssh server.
struct TailscaleEmbeddedNodeTests {
    @Test func aNodeAnotherAppEmbedsIsNotListedAndAnOfflineMacIs() {
        let json = statusJSON([
            peerJSON("mini", ips: ["100.64.0.2", "fd7a:115c:a1e0::2"]),
            peerJSON("air", ips: ["100.64.0.3"], online: false),
            peerJSON("embedded-elsewhere", ips: ["100.64.0.4"], api: nil),
            peerJSON("embedded-here", ips: ["100.64.0.5"], api: "[]"),
            peerJSON("embedded-offline", ips: ["100.64.0.6"], online: false, api: nil),
        ])
        #expect(TailscaleDiscovery.parseStatus(Data(json.utf8)) == .running(peers: [
            TailscalePeer(id: "n-air", displayName: "air", sshTarget: "air.example-tailnet.ts.net", isOnline: false),
            TailscalePeer(id: "n-mini", displayName: "mini", sshTarget: "mini.example-tailnet.ts.net", isOnline: true),
        ]))
    }
}

/// `CurrentTailnet.MagicDNSEnabled` is the tailnet's setting, not this Mac's:
/// with "Use Tailscale DNS settings" off in the Tailscale app (`CorpDNS:
/// false`) it still reads true and every peer keeps its `DNSName`, but the
/// name does not resolve here. A name is the ssh target only when it
/// resolves on this Mac to one of that peer's own `TailscaleIPs`.
@Suite(.serialized)
struct TailscaleNameResolutionTests {
    /// Records each name discovery resolves.
    private actor Asked {
        private(set) var names: Set<String> = []
        func add(_ name: String) { names.insert(name) }
    }

    /// The ssh target of each listed peer, by its ID.
    private func targets(
        _ peers: [String], within deadline: Duration = .seconds(30), resolve: @escaping TailscaleDiscovery.Resolver
    ) async throws -> [String: String] {
        let status = try await RemoteContractFixtures.withScript("cat <<'JSON'\n\(statusJSON(peers))\nJSON") {
            await TailscaleDiscovery.status(
                environment: [TailscaleDiscovery.binaryEnvironmentKey: $0, "PATH": "/usr/bin:/bin"],
                resolve: resolve, resolveTimeout: deadline
            )
        }
        guard case .running(let listed) = status else {
            Issue.record("expected a running status, got \(status)")
            return [:]
        }
        return listed.reduce(into: [:]) { $0[$1.id] = $1.sshTarget }
    }

    @Test func aNameIsTheTargetOnlyWhenItResolvesToThePeersOwnAddress() async throws {
        let own = ["100.64.0.2", "fd7a:115c:a1e0::2"]
        let answers = [
            "same-v4": ["100.64.0.2"],
            "same-v6-spelled-out": ["fd7a:115c:a1e0:0:0:0:0:2"],
            "same-among-others": ["203.0.113.7", "fd7a:115c:a1e0::2"],
            "another": ["203.0.113.7", "2001:db8::7"],
            "unresolved": [],
            "offline": ["100.64.0.2"],
        ]
        let asked = Asked()
        let targets = try await targets(
            answers.keys.map { peerJSON($0, ips: own, online: $0 != "offline") } + [peerJSON("no-valid-address", ips: ["-x", "$(id)"])]
        ) { name in
            await asked.add(name)
            return answers[name.replacingOccurrences(of: ".example-tailnet.ts.net", with: "")] ?? []
        }

        #expect(targets == [
            "n-same-v4": "same-v4.example-tailnet.ts.net",
            "n-same-v6-spelled-out": "same-v6-spelled-out.example-tailnet.ts.net",
            "n-same-among-others": "same-among-others.example-tailnet.ts.net",
            "n-another": "100.64.0.2",
            "n-unresolved": "100.64.0.2",
            "n-offline": "100.64.0.2",
        ])
        // An offline Mac is never contacted, so its name is not looked up.
        let names = await asked.names
        #expect(names.count == 6)
        #expect(!names.contains("offline.example-tailnet.ts.net"))
    }

    @Test func aResolverThatHangsFallsBackToTheIPAtItsDeadline() async throws {
        let targets = try await targets([peerJSON("mini", ips: ["100.64.0.2"])], within: .milliseconds(100)) { _ in
            try? await Task.sleep(for: .seconds(10))
            return ["100.64.0.2"]
        }
        #expect(targets == ["n-mini": "100.64.0.2"])
    }

    /// No name is answered before all are asked, so names looked up in turn
    /// would each wait for their deadline and fall back to the address.
    @Test func namesResolveAllAtOnce() async throws {
        let asked = Asked()
        let targets = try await targets((2...6).map { peerJSON("mac-\($0)", ips: ["100.64.0.2"]) }, within: .seconds(5)) { name in
            await asked.add(name)
            while await asked.names.count < 5 { try? await Task.sleep(for: .milliseconds(10)) }
            return ["100.64.0.2"]
        }
        #expect(targets.count == 5)
        #expect(targets.values.allSatisfy { $0.hasSuffix(".example-tailnet.ts.net") }, "\(targets)")
    }

    /// The live resolver answers with numeric addresses; localhost needs no network.
    @Test func theSystemResolverAnswersWithNumericAddresses() async {
        let answer = await TailscaleDiscovery.resolveOnThisMac("localhost")
        #expect(answer.contains("127.0.0.1"), "\(answer)")
        #expect(answer.allSatisfy { TailscaleDiscovery.numericAddress($0) != nil }, "\(answer)")
    }
}
