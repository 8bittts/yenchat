import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { swiftBlock } from "./fixtures/swift-block";
import { SwiftProgram } from "./fixtures/swift-program";

const search = new SwiftProgram([], () => {
	const source = readFileSync(
		"yen-app/inherited/macos/Sources/YEN/Surface View/OSSurfaceView.swift",
		"utf8",
	);
	const methods = ["Next", "Previous"].map((direction) => {
		const signature = `func navigateSearchTo${direction}() -> Bool`;
		return `${signature} ${swiftBlock(source, signature)}`;
	});
	return `
import Foundation
import os
enum AppDelegate { static let logger = Logger() }
struct Pane {
    let accepts: Bool
    func perform(action: String) -> Bool { print(action); return accepts }
}
struct View {
    let surfaceModel: Pane?
    ${methods.join("\n")}
}
for model in [nil, Pane(accepts: true), Pane(accepts: false)] {
    let view = View(surfaceModel:model)
    print(view.navigateSearchToNext())
    print(view.navigateSearchToPrevious())
}
`;
});
test("search uses the active pane and reports whether it handled the navigation", () => {
	expect(search.run([]).trim()).toBe(`false
false
navigate_search:next
true
navigate_search:previous
true
navigate_search:next
false
navigate_search:previous
false`);
});
