//
//  YENTitleUITests.swift
//  YENUITests
//
//  Created by luca on 13.10.2025.
//

import XCTest

final class YENTitleUITests: YENCustomConfigCase {
    override func setUp() async throws {
        try await super.setUp()
        try updateConfig(#"title = "YENUITestsLaunchTests""#)
    }

    @MainActor
    func testTitle() throws {
        let app = try yenApplication()
        app.launch()

        XCTAssertEqual(app.windows.firstMatch.title, "YENUITestsLaunchTests", "Oops, `title=` doesn't work!")
    }
}
