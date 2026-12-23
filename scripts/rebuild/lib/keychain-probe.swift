import Foundation

// The life of the Cursor key in a real Keychain, through the app's own sources
// (`_docs/16-rebuild.md` → Keychain, repair scripts and a 1x display in the
// guest). 128-guest-rows.ts compiles this file with TokenPlanConnection.swift
// and runs it in a disposable guest: on any other Mac it refuses to reach the
// key store, which may hold that Mac's real key. The transport answers in Cursor's
// place, so no request leaves the machine; it prints what each one would carry.
// `requests` never reaches the key store, so a test may run it on any Mac.

let arguments = CommandLine.arguments
let mode = arguments.count > 1 ? arguments[1] : ""
let key = arguments.count > 2 ? arguments[2] : ""
let refuse = arguments.contains("--refuse")

@Sendable func answer(_ request: URLRequest) async throws -> (Data, URLResponse) {
    let url = request.url!
    let bearer = request.value(forHTTPHeaderField: "Authorization") ?? ""
    let holds = bearer == "Bearer " + key ? "key" : bearer == "Bearer session" ? "session" : "other"
    let cookie = request.value(forHTTPHeaderField: "Cookie") == nil ? "none" : "sent"
    print("request=\(request.httpMethod ?? "") \(url.absoluteString) bearer=\(holds) cookie=\(cookie)")
    let end = String(Int(Date().timeIntervalSince1970 + 86_400) * 1000)
    let body = url.path.hasSuffix("exchange_user_api_key") ? #"{"accessToken":"session"}"#
        : url.path.hasSuffix("GetSandUsageStatus") ? #"{"hasNonZeroIncludedLimit":false}"#
        : #"{"planUsage":{"autoPercentUsed":25,"apiPercentUsed":50},"billingCycleEnd":"\#(end)"}"#
    return (Data(body.utf8), HTTPURLResponse(url: url, statusCode: refuse ? 401 : 200, httpVersion: nil, headerFields: nil)!)
}

@MainActor
func settle(_ connection: TokenPlanConnection) async {
    while connection.loading { try? await Task.sleep(for: .milliseconds(20)) }
}

@MainActor
func report(_ connection: TokenPlanConnection) {
    print("connected=\(connection.connected)")
    print("meters=\(connection.meters.count)")
    print("message=\(connection.message ?? "none")")
}

if mode != "requests" { requireGuest() }

print("bundle=\(Bundle.main.bundleIdentifier ?? "none")")
let client = TokenPlanClient(transport: answer)
switch mode {
case "requests":
    let pools = try await client.read(key: key)
    print("meters=\(pools.meters.count)")
case "connect":
    let connection = TokenPlanConnection(client: client)
    connection.connect(key)
    await settle(connection)
    report(connection)
case "refresh":
    let connection = TokenPlanConnection(client: client)
    connection.refresh(force: true)
    await settle(connection)
    report(connection)
case "disconnect":
    let connection = TokenPlanConnection(client: client)
    connection.disconnect()
    report(connection)
case "reset":
    print("removed=\(TokenPlanConnection.reset())")
default:
    print("mode=unknown")
    exit(2)
}
UserDefaults.standard.synchronize()
print("done=\(mode)")
