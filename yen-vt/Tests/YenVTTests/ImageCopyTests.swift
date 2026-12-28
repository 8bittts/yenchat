import Darwin
import Foundation
import Synchronization
import Testing
@testable import YenVT

struct ImageCopyTests {
    private let esc = "\u{1b}"

    private func transmit(_ image: UInt32, _ color: RGB) -> String {
        let data = Data((0..<64).flatMap { _ in [color.r, color.g, color.b] })
        return "\(esc)_Ga=T,f=24,s=8,v=8,i=\(image),p=1,q=2;\(data.base64EncodedString())\(esc)\\"
    }

    private func place(_ image: UInt32, at column: Int) -> String {
        "\(esc)[1;\(column + 1)H\(esc)_Ga=p,i=\(image),p=\(column + 1),q=2;\(esc)\\"
    }

    @Test func repeatedPlacementsUseOnePixelCopyPerGeneration() throws {
        let red = RGB(255, 0, 0)
        let query = transmit(31, red) + place(31, at: 3) + place(31, at: 6)
        let pane = try readyHexPane(query)
        defer { #expect(pane.close() != nil) }
        let frame = try pane.capture()
        try #require(frame.images.map(\.column).sorted() == [0, 3, 6])
        try #require(Set(frame.images.map(\.generation)).count == 1)
        let image = try pane.draw(frame)
        for column in [0, 3, 6] {
            #expect(image.pixel(x: column * frame.cellWidth + 2, y: 2) == red)
        }
        #expect(pane.imagePixelCopies == 1)
        let again = try pane.capture()
        #expect(again.images == frame.images)
        #expect(pane.imagePixelCopies == 1)
    }

    @Test func aRetransmissionReplacesOnlyItsOwnGeneration() throws {
        let red = RGB(255, 0, 0), green = RGB(0, 255, 0), blue = RGB(0, 0, 255)
        let initial = transmit(31, red) + place(31, at: 3)
            + "\(esc)[1;7H" + transmit(42, green) + place(42, at: 9)
        let pane = try readyHexPane(initial)
        defer { #expect(pane.close() != nil) }
        let first = try pane.capture()
        try #require(first.images.count == 4)
        try #require(Set(first.images.map(\.generation)).count == 2)
        #expect(pane.imagePixelCopies == 2)
        pane.writeOutput("\(esc)[H" + transmit(31, blue) + place(31, at: 3))
        let second = try pane.capture()
        let newImage = try #require(second.images.first { $0.imageID == 31 })
        try #require(!first.images.contains { $0.generation == newImage.generation })
        try #require(second.images.map(\.column).sorted() == [0, 3, 6, 9])
        #expect(pane.imagePixelCopies == 3)
        let bitmap = try pane.draw(second)
        for column in [0, 3, 6, 9] {
            #expect(bitmap.pixel(x: column * second.cellWidth + 2, y: 2) == (column < 6 ? blue : green))
        }
    }

    @Test func anEmptyViewportReleasesCopiesBeforeRedisplay() throws {
        let red = RGB(255, 0, 0)
        let pane = try readyHexPane(transmit(31, red))
        defer { #expect(pane.close() != nil) }
        let first = try pane.capture()
        let saved = try #require(first.images.first)
        try #require(try pane.draw(first).pixel(x: 2, y: 2) == red)
        try #require(pane.imagePixelCopies == 1)
        pane.writeOutput("\(esc)_Ga=d,d=a,q=2;\(esc)\\")
        let cleared = try pane.capture()
        try #require(cleared.images.isEmpty)
        #expect(try pane.draw(cleared).pixel(x: 2, y: 2) == cleared.background)
        pane.writeOutput(place(31, at: 0))
        let restored = try pane.capture()
        try #require(restored.images.first?.generation == saved.generation)
        #expect(try pane.draw(restored).pixel(x: 2, y: 2) == red)
        #expect(pane.imagePixelCopies == 2)
    }

    @Test func aColorConversionLeavesTheTerminalFreeToParse() throws {
        let red = RGB(255, 0, 0)
        let probe = ExecutorProbe()
        let pane = try Fixture.pane(Fixture.hexEcho(query: transmit(31, red)),
                                    switches: PaneTestSwitches(probe: probe))
        defer { #expect(pane.close() != nil) }
        try #require(waitUntil { pane.title == "ready" })
        let frame = try pane.capture()
        try #require(frame.images.count == 1)
        #expect(try pane.draw(frame).pixel(x: 2, y: 2) == red)
        let copy = probe.all.filter { $0.call == "copy_image" }
        let conversion = probe.all.filter { $0.call == "convert_image" }
        #expect(copy.map(\.onTerminalQueue) == [true])
        #expect(conversion.map(\.onTerminalQueue) == [false])
    }

    @Test func retainedFramesKeepTheirOwnPixelsAcrossClearAndRetransmission() throws {
        let red = RGB(255, 0, 0), blue = RGB(0, 0, 255)
        let pane = try readyHexPane(transmit(31, red) + "\(esc)[?2026h")
        defer { #expect(pane.close() != nil) }
        let held = try pane.capture()
        try #require(held.held)
        try #require(try pane.draw(held).pixel(x: 2, y: 2) == red)
        pane.writeOutput("\(esc)[?2026l\(esc)_Ga=d,d=a,q=2;\(esc)\\")
        let empty = try pane.capture()
        try #require(empty.images.isEmpty && !empty.held)
        #expect(try pane.draw(held).pixel(x: 2, y: 2) == red)
        pane.writeOutput("\(esc)[H" + transmit(31, blue))
        let current = try pane.capture()
        #expect(try pane.draw(current).pixel(x: 2, y: 2) == blue)
        #expect(try pane.draw(held).pixel(x: 2, y: 2) == red)
    }

    @Test func anOlderEmptyCaptureCannotRemoveANewerFramesImage() throws {
        let first = Mutex(true)
        let captured = DispatchSemaphore(value: 0)
        let resume = DispatchSemaphore(value: 0)
        let completed = DispatchGroup()
        let gate = PaneTestSwitches(liveCaptureError: {
            let pause = first.withLock { first in
                defer { first = false }
                return first
            }
            guard pause else { return nil }
            captured.signal()
            return resume.wait(timeout: .now() + 10) == .success ? nil : VTError.host("capture failed to resume")
        })
        let pane = try Fixture.pane(Fixture.hexEcho(query: ""), switches: gate)
        defer { #expect(pane.close() != nil) }
        try #require(waitUntil { pane.title == "ready" })
        let prior = Mutex<FrameModel?>(nil)
        DispatchQueue.global().async(group: completed) {
            let frame = try? pane.capture()
            prior.withLock { $0 = frame }
        }
        defer {
            resume.signal()
            #expect(completed.wait(timeout: .now() + 5) == .success)
        }
        try #require(captured.wait(timeout: .now() + 5) == .success)
        let red = RGB(255, 0, 0)
        pane.writeOutput(transmit(31, red))
        let later = try pane.capture()
        try #require(try pane.draw(later).pixel(x: 2, y: 2) == red)
        resume.signal()
        try #require(completed.wait(timeout: .now() + 5) == .success)
        #expect(prior.withLock { $0?.images.isEmpty } == true)
        #expect(try pane.draw(later).pixel(x: 2, y: 2) == red)
        _ = try pane.capture()
        #expect(pane.imagePixelCopies == 1)
    }

    @Test func aChildCanFlushItsFinalOutputWhilePixelsAreConverting() throws {
        let root = Fixture.scratch.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: root) }
        let gate = root.appendingPathComponent("release").path
        try #require(mkfifo(gate, 0o600) == 0)
        let fd = open(gate, O_RDWR | O_NONBLOCK | O_CLOEXEC)
        try #require(fd >= 0)
        defer { close(fd) }
        let initial = Data((transmit(31, RGB(255, 0, 0)) + "\(esc)]2;ready\u{7}").utf8)
        let suffix = Data(repeating: 65, count: 65_536) + Data("DONE".utf8)
        try initial.write(to: root.appendingPathComponent("image"), options: .withoutOverwriting)
        try suffix.write(to: root.appendingPathComponent("suffix"), options: .withoutOverwriting)

        let converting = DispatchSemaphore(value: 0)
        let resume = DispatchSemaphore(value: 0)
        let completed = DispatchGroup()
        let resumed = Mutex(false)
        let probe = ExecutorProbe { record in
            guard record.call == "convert_image" else { return }
            converting.signal()
            let ok = resume.wait(timeout: .now() + 20) == .success
            resumed.withLock { $0 = ok }
        }
        let command = "stty raw -echo && /bin/cat image && IFS= read -r < release && exec /bin/cat suffix"
        let pane = try Fixture.pane(Fixture.command(command, cwd: root.path), switches: PaneTestSwitches(probe: probe))
        defer { #expect(pane.close() != nil) }
        try #require(waitUntil { pane.title == "ready" })
        let captured = Mutex<FrameModel?>(nil)
        DispatchQueue.global().async(group: completed) {
            let frame = try? pane.capture()
            captured.withLock { $0 = frame }
        }
        defer {
            resume.signal()
            #expect(completed.wait(timeout: .now() + 5) == .success)
        }
        try #require(converting.wait(timeout: .now() + 5) == .success)
        var newline: UInt8 = 10
        try #require(write(fd, &newline, 1) == 1)
        try #require(pane.waitForExit(timeout: 5))
        try #require(pane.waitForOutputEnd(timeout: 5))
        #expect(pane.exitStatus?.code == 0)
        #expect(pane.bytesRead == initial.count + suffix.count)
        #expect(try pane.screenText().contains("AAAAADONE"))
        resume.signal()
        try #require(completed.wait(timeout: .now() + 5) == .success)
        #expect(resumed.withLock { $0 })
        let frame = try #require(captured.withLock { $0 })
        #expect(try pane.draw(frame).pixel(x: 2, y: 2) == RGB(255, 0, 0))
    }

    @Test func aHoldKeepsTheOriginalImageEvenBeforeItsFirstDraw() throws {
        let red = RGB(255, 0, 0), blue = RGB(0, 0, 255)
        let query = transmit(31, red) + "\(esc)[?2026h\(esc)[H" + transmit(31, blue)
        let pane = try readyHexPane(query)
        defer { #expect(pane.close() != nil) }
        let held = try pane.capture()
        try #require(held.held && held.images.count == 1)
        #expect(try pane.draw(held).pixel(x: 2, y: 2) == red)
        pane.writeOutput("\(esc)[?2026l")
        let next = try pane.capture()
        try #require(!next.held && next.images.count == 1)
        #expect(try pane.draw(next).pixel(x: 2, y: 2) == blue)
        #expect(try pane.draw(held).pixel(x: 2, y: 2) == red)
    }

    // The engine prepares a frame's images under the terminal lock (renderer/generic.zig:1512).
    @Test(arguments: [false, true]) func aFrameKeepsAPictureThatGoesRightAfterItsUpdate(deleted: Bool) throws {
        let red = RGB(255, 0, 0), blue = RGB(0, 0, 255)
        let next = deleted ? "\(esc)_Ga=d,d=A,q=2;\(esc)\\" : "\(esc)[H" + transmit(31, blue)
        let core = Mutex<TerminalCore?>(nil)
        let probe = ExecutorProbe { record in
            guard record.call == "clean", let core = core.withLock({ $0.take() }) else { return }
            core.write(Array(next.utf8))
        }
        let pane = try Fixture.pane(Fixture.hexEcho(query: transmit(31, red)), switches: PaneTestSwitches(probe: probe))
        defer { #expect(pane.close() != nil) }
        try #require(waitUntil { pane.title == "ready" })
        core.withLock { $0 = pane.core }
        let frame = try pane.capture()
        try #require(core.withLock { $0 == nil })
        // Nothing may read the places before the update ends (vt/render.h, begin_update).
        #expect(probe.all.filter { $0.call == "end_update" }.map(\.onTerminalQueue) == [true])
        #expect(frame.images.count == 1 && frame.imagePixels.keys.sorted() == frame.images.map(\.generation))
        #expect(try pane.draw(frame).pixel(x: 2, y: 2) == red)
        let after = try pane.capture()
        #expect(try pane.draw(after).pixel(x: 2, y: 2) == (deleted ? after.background : blue))
    }

    @Test func aSlowerConversionCannotDisplaceANewerGeneration() throws {
        try overlappingCaptures(held: false)
    }

    @Test func aSecondHeldDrawKeepsTheImageStillBeingConverted() throws {
        try overlappingCaptures(held: true)
    }

    private func overlappingCaptures(held: Bool) throws {
        let first = Mutex(true)
        let converting = DispatchSemaphore(value: 0)
        let resume = DispatchSemaphore(value: 0)
        let completed = DispatchGroup()
        let resumed = Mutex(false)
        let probe = ExecutorProbe { record in
            guard record.call == "convert_image" else { return }
            let pause = first.withLock { first in
                defer { first = false }
                return first
            }
            guard pause else { return }
            converting.signal()
            let ok = resume.wait(timeout: .now() + 15) == .success
            resumed.withLock { $0 = ok }
        }
        let red = RGB(255, 0, 0), blue = RGB(0, 0, 255)
        let query = transmit(31, red) + (held ? "\(esc)[?2026h" : "")
        let pane = try Fixture.pane(Fixture.hexEcho(query: query), holdTimeout: 30, switches: PaneTestSwitches(probe: probe))
        defer { #expect(pane.close() != nil) }
        try #require(waitUntil { pane.title == "ready" })
        let prior = Mutex<FrameModel?>(nil)
        DispatchQueue.global().async(group: completed) {
            let frame = try? pane.capture()
            prior.withLock { $0 = frame }
        }
        defer {
            resume.signal()
            #expect(completed.wait(timeout: .now() + 5) == .success)
        }
        try #require(converting.wait(timeout: .now() + 5) == .success)
        pane.writeOutput("\(esc)[H" + transmit(31, blue))
        let current = try pane.capture()
        let expected = held ? red : blue
        try #require(current.held == held)
        #expect(try pane.draw(current).pixel(x: 2, y: 2) == expected)
        resume.signal()
        try #require(completed.wait(timeout: .now() + 5) == .success)
        try #require(resumed.withLock { $0 })
        let saved = try #require(prior.withLock { $0 })
        #expect(try pane.draw(saved).pixel(x: 2, y: 2) == red)
        #expect(try pane.draw(current).pixel(x: 2, y: 2) == expected)
        #expect(try pane.draw(pane.capture()).pixel(x: 2, y: 2) == expected)
        if held {
            #expect(pane.imagePixelCopies == 1)
            pane.writeOutput("\(esc)[?2026l")
            #expect(try pane.draw(pane.capture()).pixel(x: 2, y: 2) == blue)
        }
        #expect(pane.imagePixelCopies == 2)
        #expect(probe.all.filter { $0.call == "copy_image" }.map(\.onTerminalQueue) == [true, true])
        #expect(probe.all.filter { $0.call == "convert_image" }.allSatisfy { !$0.onTerminalQueue })
    }
}
