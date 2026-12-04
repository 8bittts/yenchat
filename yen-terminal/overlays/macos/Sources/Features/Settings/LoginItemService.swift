import ServiceManagement

/// The login item behind Open YEN at Login.
///
/// A seam, so a test can drive the switch without registering the test host
/// with the system.
@MainActor
protocol LoginItemService {
    var status: SMAppService.Status { get }
    func register() throws
    func unregister() throws
}

/// The app's own login item, through `SMAppService`.
struct SystemLoginItemService: LoginItemService {
    var status: SMAppService.Status { SMAppService.mainApp.status }

    func register() throws {
        try SMAppService.mainApp.register()
    }

    func unregister() throws {
        try SMAppService.mainApp.unregister()
    }
}
