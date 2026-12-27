import CoreGraphics

/// Points are measured from the top left of the pane.
extension HostPane {
    public var mouseCaptured: Bool { false }

    /// Answers whether the pane used the press.
    public func press(_ button: HostButton, down: Bool, mods: UInt16) -> Bool { false }

    public func movePointer(to point: CGPoint, mods: UInt16) {}

    public func scroll(x: Double, y: Double, precise: Bool, momentum: UInt8) {}

    public func setPressure(stage: UInt32) {}
}
