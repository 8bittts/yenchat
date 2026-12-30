// What may end a measuring session (scripts/rebuild/147-quiet-session.ts):
// prints one line twice a second until it is stopped.
//   at=<ms since 1970> locked=<0|1> asleep=<0|1> slept=<seconds> input=<seconds>
// `asleep` is the display, `slept` is how long the Mac itself has slept since
// its start, and `input` is the time since a person last used a key, a button,
// the pointer or the scroll wheel. A key posted to one process, as
// 34-measure-key-latency.swift does, is no such input.
import CoreGraphics
import Foundation

let PERSON: [CGEventType] = [.keyDown, .flagsChanged, .leftMouseDown, .rightMouseDown, .otherMouseDown, .mouseMoved,
                             .leftMouseDragged, .scrollWheel]

func seconds(_ clock: clockid_t) -> Double { Double(clock_gettime_nsec_np(clock)) / 1e9 }

while true {
    let session = CGSessionCopyCurrentDictionary() as? [String: Any]
    let locked = session == nil || session?["CGSSessionScreenIsLocked"] as? Bool == true
    let asleep = CGDisplayIsAsleep(CGMainDisplayID()) != 0
    let input = PERSON.map { CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: $0) }.min() ?? -1
    print("at=\(Int(Date().timeIntervalSince1970 * 1000)) locked=\(locked ? 1 : 0) asleep=\(asleep ? 1 : 0)",
          "slept=\(Int(seconds(CLOCK_MONOTONIC_RAW) - seconds(CLOCK_UPTIME_RAW))) input=\(String(format: "%.1f", input))")
    fflush(stdout)
    usleep(500_000)
}
