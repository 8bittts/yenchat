import Foundation
import Testing
@testable import YEN

/// Fake Tailscale and ssh: counts every call and can hold calls open until
/// the test releases them.
actor FakeHostServices {
    private(set) var statusCalls = 0
    private(set) var listCalls: [String] = []
    private var status: TailscaleStatus
    private var lists: [String: RemoteSessionList]
    private var holdsStatus = false
    private var holdsLists = false
    private var waiting: [CheckedContinuation<Void, Never>] = []

    init(status: TailscaleStatus, lists: [String: RemoteSessionList] = [:]) {
        self.status = status
        self.lists = lists
    }

    func setStatus(_ value: TailscaleStatus) { status = value }
    func setList(_ value: RemoteSessionList, for target: String) { lists[target] = value }
    func holdStatus() { holdsStatus = true }
    func holdLists() { holdsLists = true }

    func release() {
        (holdsStatus, holdsLists) = (false, false)
        waiting.forEach { $0.resume() }
        waiting = []
    }

    private func nextStatus() async -> TailscaleStatus {
        statusCalls += 1
        if holdsStatus { await withCheckedContinuation { waiting.append($0) } }
        return status
    }

    private func nextList(_ target: String) async -> RemoteSessionList {
        listCalls.append(target)
        if holdsLists { await withCheckedContinuation { waiting.append($0) } }
        return lists[target] ?? .sessions([], complete: true)
    }

    nonisolated var services: RemoteHostsStore.Services {
        RemoteHostsStore.Services(
            status: { await self.nextStatus() },
            list: { await self.nextList($0) }
        )
    }

    /// Waits until the store has asked for `statuses` statuses and `listings`
    /// listings, then gives it time to ask for more.
    func waitForCalls(statuses: Int, listings: Int = 0) async {
        for _ in 0..<1000 where statusCalls < statuses || listCalls.count < listings {
            try? await Task.sleep(for: .milliseconds(10))
        }
        try? await Task.sleep(for: .milliseconds(50))
    }
}

@MainActor
private final class FakeTimer: RemoteHostsTimer {
    let interval: TimeInterval
    let fire: @MainActor @Sendable () -> Void
    private(set) var isValid = true

    init(interval: TimeInterval, fire: @escaping @MainActor @Sendable () -> Void) {
        self.interval = interval
        self.fire = fire
    }

    nonisolated func invalidate() {
        MainActor.assumeIsolated { isValid = false }
    }
}

@MainActor
private final class FakeScheduler {
    private(set) var timers: [FakeTimer] = []

    var scheduler: RemoteHostsStore.Scheduler {
        { [unowned self] interval, fire in
            let timer = FakeTimer(interval: interval, fire: fire)
            self.timers.append(timer)
            return timer
        }
    }
}

@MainActor
private final class Clock {
    var now = Date(timeIntervalSince1970: 1_800_000_000)
}

@MainActor
@Suite(.serialized)
struct RemoteHostsStoreTests {
    private let mini = TailscalePeer(id: "nMini", displayName: "Mini", sshTarget: "mini.example.ts.net", isOnline: true)
    private let air = TailscalePeer(id: "nAir", displayName: "Air", sshTarget: "100.64.0.8", isOnline: false)
    private let session = RemoteSession(id: UUID(uuidString: "6F1D2C3B-0A4E-4F5A-9B8C-1D2E3F4A5B6C")!, state: .detached, started: nil, directory: "/Users/dev/project")
    private let scheduler = FakeScheduler()
    private let clock = Clock()

    private func makeStore(_ fake: FakeHostServices) -> RemoteHostsStore {
        RemoteHostsStore(services: fake.services, scheduler: scheduler.scheduler, now: { [clock] in clock.now })
    }

    /// Waits for the refresh that makes `count` of them, to its end: a request
    /// during a refresh starts no other.
    private func waitForRefresh(_ count: Int, of store: RemoteHostsStore, _ fake: FakeHostServices) async {
        await fake.waitForCalls(statuses: count)
        for _ in 0..<1000 where store.snapshot.isRefreshing {
            try? await Task.sleep(for: .milliseconds(10))
        }
    }

    @Test func doesNothingWhileNoSurfaceIsVisible() async {
        let fake = FakeHostServices(status: .running(peers: [mini]))
        let store = makeStore(fake)

        await fake.waitForCalls(statuses: 0)

        #expect(await fake.statusCalls == 0)
        #expect(await fake.listCalls.isEmpty)
        #expect(scheduler.timers.isEmpty)
        #expect(!store.hasTimer)
        #expect(store.snapshot == RemoteHostsStore.Snapshot())
    }

    /// Only the surface asks here: a call of `refresh()` would start the run
    /// that the test must see the surface and the timer start.
    @Test func aVisibleSurfaceRefreshesNowAndOnTheTimerUntilTheLastOneHides() async {
        let fake = FakeHostServices(status: .running(peers: []))
        let store = makeStore(fake)
        let first = NSObject(), second = NSObject()

        store.surfaceDidAppear(first)
        await waitForRefresh(1, of: store, fake)
        #expect(await fake.statusCalls == 1)
        #expect(scheduler.timers.map(\.interval) == [30])

        // A second surface shares the timer; appearing twice is idempotent.
        store.surfaceDidAppear(second)
        store.surfaceDidAppear(first)
        #expect(scheduler.timers.count == 1)

        scheduler.timers[0].fire()
        await waitForRefresh(2, of: store, fake)
        #expect(await fake.statusCalls == 2)

        store.surfaceDidDisappear(first)
        #expect(scheduler.timers[0].isValid)
        store.surfaceDidDisappear(second)
        #expect(!scheduler.timers[0].isValid)
        #expect(!store.hasTimer)

        // A timer that fires late, after the last surface closed, does no work.
        scheduler.timers[0].fire()
        await waitForRefresh(2, of: store, fake)
        #expect(await fake.statusCalls == 2)
    }

    @Test func reopeningWithinTheFreshnessWindowReusesTheLastRefresh() async {
        let fake = FakeHostServices(status: .running(peers: []))
        let store = makeStore(fake)
        for (elapsed, runs) in [(0, 1), (29, 1), (30, 2)] {
            clock.now = Date(timeIntervalSince1970: 1_800_000_000 + Double(elapsed))
            let surface = NSObject()
            store.surfaceDidAppear(surface)
            await waitForRefresh(runs, of: store, fake)
            #expect(await fake.statusCalls == runs, "after \(elapsed) s")
            store.surfaceDidDisappear(surface)
        }
    }

    @Test func overlappingRefreshesShareOneInFlightRefresh() async {
        let fake = FakeHostServices(status: .running(peers: [mini]))
        await fake.holdStatus()
        let store = makeStore(fake)
        let surface = NSObject()

        store.surfaceDidAppear(surface)
        let first = store.refresh()
        let second = store.refresh()
        scheduler.timers[0].fire()
        await fake.waitForCalls(statuses: 1)
        #expect(store.snapshot.isRefreshing)
        #expect(await fake.statusCalls == 1)

        await fake.release()
        await first.value
        await second.value
        #expect(!store.snapshot.isRefreshing)
        #expect(await fake.statusCalls == 1)
        #expect(await fake.listCalls == [mini.sshTarget])
        store.surfaceDidDisappear(surface)
    }

    @Test func listsOnlyOnlinePeersAndKeepsTheLastListingWhileRefreshing() async {
        let fake = FakeHostServices(
            status: .running(peers: [air, mini]),
            lists: [mini.sshTarget: .sessions([session], complete: true)]
        )
        let store = makeStore(fake)

        await store.refresh().value
        #expect(await fake.listCalls == [mini.sshTarget])
        #expect(store.snapshot.peerStates == [
            air.id: .offline,
            mini.id: .listed(.sessions([session], complete: true)),
        ])

        // The next refresh shows the previous listing until the new one lands.
        await fake.holdLists()
        await fake.setList(.firstConnectionNeeded, for: mini.sshTarget)
        let again = store.refresh()
        await fake.waitForCalls(statuses: 2, listings: 2)
        #expect(store.snapshot.peerStates[mini.id] == .listed(.sessions([session], complete: true)))
        await fake.release()
        await again.value
        #expect(store.snapshot.peerStates[mini.id] == .listed(.firstConnectionNeeded))
    }

    @Test func theStatusIsUnknownUntilTailscaleAnswersAndPeersThatLeaveAreDropped() async {
        let fake = FakeHostServices(status: .running(peers: [mini]))
        await fake.holdStatus()
        let store = makeStore(fake)

        let refresh = store.refresh()
        await fake.waitForCalls(statuses: 1)
        #expect(store.snapshot.status == nil)
        await fake.release()
        await refresh.value
        #expect(store.snapshot.status == .running(peers: [mini]))

        await fake.setStatus(.stopped)
        await store.refresh().value
        #expect(store.snapshot.status == .stopped)
        #expect(store.snapshot.peerStates.isEmpty)
        #expect(store.snapshot.peers.isEmpty)
    }
}
