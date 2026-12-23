import CoreGraphics
import Foundation

// Give the guest's display its 1x mode of the same size, until the next login
// (`_docs/16-rebuild.md` → Keychain, repair scripts and a 1x display in the
// guest). 128-guest-rows.ts compiles it and runs it in a disposable guest.

requireGuest()
let display = CGMainDisplayID()
let options = [kCGDisplayShowDuplicateLowResolutionModes: true] as CFDictionary
let modes = CGDisplayCopyAllDisplayModes(display, options) as? [CGDisplayMode] ?? []
guard let now = CGDisplayCopyDisplayMode(display),
      let flat = modes.first(where: {
          $0.width == now.width && $0.height == now.height && $0.pixelWidth == $0.width && $0.isUsableForDesktopGUI()
      }) else {
    print("mode=none")
    exit(1)
}
print("before=\(now.width)x\(now.height) in \(now.pixelWidth)x\(now.pixelHeight) pixels")
var change: CGDisplayConfigRef?
guard CGBeginDisplayConfiguration(&change) == .success,
      CGConfigureDisplayWithDisplayMode(change, display, flat, nil) == .success,
      CGCompleteDisplayConfiguration(change, .forSession) == .success else {
    print("mode=refused")
    exit(1)
}
print("mode=\(flat.width)x\(flat.height) in \(flat.pixelWidth)x\(flat.pixelHeight) pixels")
