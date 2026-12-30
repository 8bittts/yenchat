struct FinishedFrame {
    let time: UInt64
    let corner: UInt32?
}

/// A true-color space in the first cell alternates red and green. A color conversion may mix the channels.
nonisolated func answer(_ frames: [FinishedFrame], after write: UInt64, before end: UInt64, red: Bool) -> FinishedFrame? {
    let candidates = frames.filter { $0.time > write && $0.time < end }
    func matches(_ frame: FinishedFrame) -> Bool {
        guard let pixel = frame.corner else { return false }
        let r = pixel >> 16 & 255, g = pixel >> 8 & 255, b = pixel & 255
        return b < 128 && (red ? r > 200 && g < 128 : g > 200 && r < 128)
    }
    guard let first = candidates.first(where: matches), let last = candidates.last, matches(last) else {
        return nil
    }
    return first
}
