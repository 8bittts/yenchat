import Foundation
import Testing
@testable import YEN

struct SurfaceRouteEnvironmentTests {
    /// Agent hooks and the `yen` command read the variable to name the pane they run in.
    @Test func aPaneGetsItsOwnRouteUnlessItInheritsOne() {
        let route = UUID()
        for (inherited, expected) in [(nil, route.uuidString), ("inherited-route-id", "inherited-route-id")] {
            var config = YEN.SurfaceConfiguration()
            config.environmentVariables = ["LANG": "en_US.UTF-8"]
            config.environmentVariables["YEN_SURFACE_ID"] = inherited

            config.setRouteEnvironmentID(route)

            #expect(config.environmentVariables == ["LANG": "en_US.UTF-8", "YEN_SURFACE_ID": expected])
        }
    }
}
