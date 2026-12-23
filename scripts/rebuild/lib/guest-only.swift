import Foundation

/// Whether this Mac is a virtual machine. The guest tools change a Keychain and a display, so they
/// refuse to run on a Mac that a person uses.
func isGuest() -> Bool {
    var size = 0
    sysctlbyname("hw.model", nil, &size, nil, 0)
    var model = [UInt8](repeating: 0, count: size)
    guard size > 0, sysctlbyname("hw.model", &model, &size, nil, 0) == 0 else { return false }
    return String(decoding: model, as: UTF8.self).hasPrefix("VirtualMac")
}

func requireGuest() {
    guard !isGuest() else { return }
    print("machine=not a guest")
    exit(3)
}
