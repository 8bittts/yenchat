import Foundation
import Testing
@testable import YEN

// The Hosts store rules RemoteHostsStoreTests leaves open
// (_docs/01-architecture.md -> Hosts store).

@MainActor
private final class InertTimer: RemoteHostsTimer {
    nonisolated func invalidate() {}
}

@MainActor
@Suite(.serialized)
struct RemoteHostsStoreContractTests {
    private func store(_ fake: FakeHostServices) -> RemoteHostsStore {
        RemoteHostsStore(services: fake.services, scheduler: { _, _ in InertTimer() })
    }

    private func peers(_ count: Int) -> [TailscalePeer] {
        (1...count).map { TailscalePeer(id: "n\($0)", displayName: "Mac \($0)", sshTarget: "mac-\($0).example.ts.net", isOnline: true) }
    }

    @Test func atMostFourListingsRunAtOnceAndAMacNeverListedShowsLoading() async {
        let all = peers(6)
        let fake = FakeHostServices(status: .running(peers: all))
        await fake.holdLists()
        let store = store(fake)
        let refresh = store.refresh()
        await fake.waitForCalls(statuses: 1, listings: 4)
        #expect(await fake.listCalls.count == 4)
        #expect(store.snapshot.peerStates == all.reduce(into: [:]) { $0[$1.id] = .loading })

        await fake.release()
        await refresh.value
        #expect(Set(await fake.listCalls) == Set(all.map(\.sshTarget)))
        #expect(store.snapshot.peerStates == all.reduce(into: [:]) { $0[$1.id] = .listed(.sessions([], complete: true)) })
    }

    @Test func aRefreshRunningWhenTheLastSurfaceHidesFinishes() async {
        let peer = peers(1)[0]
        let fake = FakeHostServices(status: .running(peers: [peer]))
        await fake.holdStatus()
        let store = store(fake)
        let surface = NSObject()
        store.surfaceDidAppear(surface)
        await fake.waitForCalls(statuses: 1)
        store.surfaceDidDisappear(surface)
        let running = store.refresh()
        await fake.release()
        await running.value
        #expect(store.snapshot.status == .running(peers: [peer]))
        #expect(store.snapshot.peerStates[peer.id] == .listed(.sessions([], complete: true)))
        #expect(await fake.statusCalls == 1)
    }
}
