import Dispatch
import Synchronization
import Testing
@testable import YenVT

struct ProcessEventTests {
    @Test func processSubscriptionSkipsTerminalEventsWithoutChangingOtherSubscribers() throws {
        let all = EventRecorder()
        let events = Mutex<[PaneEvent]>([])
        let queue = DispatchQueue(label: "test.process.events")
        let process = EventSink(queue: queue, processOnly: true) { event in
            dispatchPrecondition(condition: .onQueue(queue))
            events.withLock { $0.append(event) }
        }
        let exit = PaneEvent.childExited(ProcessExit(waitStatus: 23 << 8))
        let stream: [PaneEvent] = [.bell, .title("before"), exit, .title("after"), .bell, .outputEnded]
        for event in stream {
            process.send(event)
            all.sink.send(event)
        }
        process.drain()
        #expect(events.withLock { $0 } == [exit, .outputEnded])
        #expect(all.events == stream)
    }
}
