import Foundation
import Security
import SwiftUI

/// The optional Cursor connection: the one part of the token menu that holds a credential and
/// opens a network connection. It uses only an API key the user gives YEN and two usage reads from
/// Cursor's dashboard service on api2.cursor.sh: the Cursor billing-cycle pools and the Grok Bot
/// weekly pool. Nothing is sent but the key and the session token Cursor returns for it.
struct TokenPlanClient: Sendable {
    typealias Transport = @Sendable (URLRequest) async throws -> (Data, URLResponse)
    var transport: Transport = { try await TokenPlanHTTP.session.data(for: $0) }

    enum Failure: Error { case signIn, response }
    struct Pools: Sendable {
        let meters: [TokenPlanMeter]
        let partial: Bool
    }

    func read(key: String) async throws -> Pools {
        struct Login: Decodable { let accessToken: String }
        let exchange = try await request("auth/exchange_user_api_key", token: key)
        let token = try JSONDecoder().decode(Login.self, from: exchange).accessToken
        guard !token.isEmpty else { throw Failure.signIn }
        async let monthly = fetchPool("GetCurrentPeriodUsage", token: token)
        async let weekly = fetchPool("GetSandUsageStatus", token: token)
        let (period, bot) = await (monthly, weekly)
        guard period != nil || bot != nil else { throw Failure.response }
        return Pools(meters: (period ?? []) + (bot ?? []), partial: period == nil || bot == nil)
    }

    private func fetchPool(_ method: String, token: String) async -> [TokenPlanMeter]? {
        guard let data = try? await request("aiserver.v1.DashboardService/" + method, token: token),
              let object = try? JSONSerialization.jsonObject(with: data) as? TokenRecord.Object else { return nil }
        if method == "GetSandUsageStatus" {
            guard let entitled = object["hasNonZeroIncludedLimit"] as? Bool else { return nil }
            if !entitled { return [] }
            guard let meter = TokenPlanMeter(TokenPlanMeter.grokBotLabel, percent: object["usagePercent"],
                                             reset: TokenRecord.date(object["nextResetTimestampUtc"])) else { return nil }
            return [meter]
        }
        guard let usage = object["planUsage"] as? TokenRecord.Object else { return [] }
        let epoch = (object["billingCycleEnd"] as? String).flatMap(Double.init) ?? object["billingCycleEnd"] as? Double
        let end = epoch.map { Date(timeIntervalSince1970: $0 / 1000) }
        let models = TokenPlanMeter("Cursor models", percent: usage["autoPercentUsed"], reset: end)
        let other = TokenPlanMeter("Cursor other models", percent: usage["apiPercentUsed"], reset: end)
        if let models, let other, models.percent == other.percent {
            return [TokenPlanMeter("Cursor all models", percent: models.percent, reset: end)!]
        }
        let separate = [models, other].compactMap { $0 }
        if !separate.isEmpty { return separate }
        return [TokenPlanMeter("Cursor included", percent: usage["totalPercentUsed"], reset: end)].compactMap { $0 }
    }

    private func request(_ path: String, token: String) async throws -> Data {
        try Task.checkCancellation()
        let base = URL(string: "https://api2.cursor.sh")!
        var request = URLRequest(url: base.appendingPathComponent(path), timeoutInterval: 15)
        request.httpMethod = "POST"
        request.httpBody = Data("{}".utf8)
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        let (data, response) = try await transport(request)
        let status = (response as? HTTPURLResponse)?.statusCode
        if status == 401 || status == 403 { throw Failure.signIn }
        guard status == 200 else { throw Failure.response }
        return data
    }
}

private final class TokenPlanHTTP: NSObject, URLSessionTaskDelegate {
    static let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        return URLSession(configuration: config, delegate: TokenPlanHTTP(), delegateQueue: nil)
    }()

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

/// The saved key: one generic password of YEN's own. The test host never reaches the Keychain,
/// because a suite must not read, change or delete an item on the machine that runs it.
private enum TokenPlanKey {
    static var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: (Bundle.main.bundleIdentifier ?? "com.yenchat.yen") + ".token-usage",
         kSecAttrAccount as String: "cursor-plan"]
    }

    static func save(_ key: String) -> Bool {
        guard !isRunningUnderXCTest() else { return false }
        var item = query
        item[kSecValueData as String] = Data(key.utf8)
        item[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        let result = SecItemAdd(item as CFDictionary, nil)
        if result == errSecDuplicateItem {
            return SecItemUpdate(query as CFDictionary, [kSecValueData as String: Data(key.utf8)] as CFDictionary) == errSecSuccess
        }
        return result == errSecSuccess
    }

    static func read() -> String? {
        guard !isRunningUnderXCTest() else { return nil }
        var request = query
        request[kSecReturnData as String] = true
        var data: CFTypeRef?
        guard SecItemCopyMatching(request as CFDictionary, &data) == errSecSuccess, let bytes = data as? Data else { return nil }
        return String(data: bytes, encoding: .utf8)
    }

    static func remove() -> Bool {
        guard !isRunningUnderXCTest() else { return true }
        let result = SecItemDelete(query as CFDictionary)
        return result == errSecSuccess || result == errSecItemNotFound
    }
}

@MainActor
final class TokenPlanConnection: ObservableObject {
    nonisolated static let enabledKey = "com.yenchat.yen.tokenUsage.cursorPlan"
    /// The shortest time between two reads the menu starts by itself.
    static let interval: TimeInterval = 300
    @Published private(set) var connected: Bool
    @Published private(set) var meters: [TokenPlanMeter] = [] {
        didSet { if meters != oldValue { changed?() } }
    }
    /// Called when the pools change, so the menu redraws Grok's row and checks the limit alerts.
    var changed: (() -> Void)?
    @Published private(set) var message: String?
    @Published private(set) var loading = false
    private var task: Task<Void, Never>?
    private var lastAttempt = Date.distantPast
    private let client: TokenPlanClient
    private let savedKey: @Sendable () -> String?

    /// A test supplies the client, the saved key and the connection state, so it never touches the
    /// Keychain or the network. The test host starts disconnected whatever its preferences say.
    init(client: TokenPlanClient = TokenPlanClient(), savedKey: @escaping @Sendable () -> String? = { TokenPlanKey.read() },
         connected: Bool = TokenPlanConnection.storedConnection) {
        self.client = client
        self.savedKey = savedKey
        self.connected = connected
    }

    nonisolated static var storedConnection: Bool {
        !isRunningUnderXCTest() && UserDefaults.standard.bool(forKey: enabledKey)
    }

    /// Reset All Settings disconnects: it removes the saved key and the connection switch.
    @discardableResult
    static func reset(defaults: UserDefaults = .standard, removeKey: () -> Bool = TokenPlanKey.remove) -> Bool {
        defaults.removeObject(forKey: enabledKey)
        return removeKey()
    }

    func connect(_ key: String) {
        let key = key.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !key.isEmpty else { return }
        load(entered: key)
    }

    func refresh(force: Bool = false) {
        guard connected, task == nil, force || Date().timeIntervalSince(lastAttempt) >= Self.interval else { return }
        load(entered: nil)
    }

    /// Reads the pools with a key the user just entered, and then saves it, or with the saved key.
    private func load(entered: String?) {
        stop()
        loading = true
        message = nil
        lastAttempt = Date()
        task = Task { [savedKey] in
            // The Keychain can stop to ask for a password, and YEN reads the key while it starts.
            var key = entered
            if key == nil { key = await Task.detached { savedKey() }.value }
            guard !Task.isCancelled else { return }
            if let key { await read(key: key, save: entered != nil) } else { message = "Unlock the Keychain or reconnect to Cursor." }
            guard !Task.isCancelled else { return }
            loading = false
            task = nil
        }
    }

    private func read(key: String, save: Bool) async {
        do {
            let pools = try await client.read(key: key)
            try Task.checkCancellation()
            if save {
                guard TokenPlanKey.save(key) else {
                    throw CocoaError(.fileWriteNoPermission)
                }
                UserDefaults.standard.set(true, forKey: Self.enabledKey)
                connected = true
            }
            meters = pools.meters
            if pools.partial { message = "Some Cursor plan readings are unavailable." }
            else if meters.isEmpty { message = "No included plan pools reported." }
        } catch {
            guard !Task.isCancelled else { return }
            // A dropped request keeps the last reading; each pool still expires at its own reset.
            if case TokenPlanClient.Failure.signIn = error {
                meters = []
                message = "Cursor rejected the key. Check it and reconnect."
            } else if error is CocoaError { message = "Couldn’t save the key in Keychain." }
            else { message = "Couldn’t read the Cursor plan. Try again." }
        }
    }

    func disconnect() {
        stop()
        guard TokenPlanKey.remove() else { message = "Unlock the Keychain and try disconnecting again."; return }
        UserDefaults.standard.removeObject(forKey: Self.enabledKey)
        connected = false
        meters = []
        message = nil
    }

    func stop() {
        task?.cancel()
        task = nil
        loading = false
    }
}
