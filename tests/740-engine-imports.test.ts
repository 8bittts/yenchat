import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { SwiftProgram } from "./fixtures/swift-program";

const compiler = execFileSync("/usr/bin/xcrun", ["--find", "swiftc"], {
	encoding: "utf8",
}).trim();
const host = join(dirname(compiler), "../lib/swift/host");
const scan = new SwiftProgram(
	[],
	() => `
import Foundation
import SwiftParser
import SwiftSyntax

func engineNames(_ source: String) -> [String] {
    let tree = Parser.parse(source: source)
    precondition(!tree.hasError, "Swift parse failed")
    return tree.tokens(viewMode: .sourceAccurate).compactMap { token in
        guard case .identifier(let name) = token.tokenKind else { return nil }
        let value = name.trimmingCharacters(in: CharacterSet(charactersIn: "\u0060"))
        return value == "YENKit" || value == "YenVTDebug" || value.hasPrefix("yen_") ? value : nil
    }
}

if CommandLine.arguments[1] == "--control" {
    for name in engineNames(CommandLine.arguments[2]) { print(name) }
} else {
    for file in CommandLine.arguments.dropFirst() {
        let source = try String(contentsOfFile: file, encoding: .utf8)
        for name in engineNames(source) { print(file, name) }
    }
    print("parsed",CommandLine.arguments.count - 1)
}
`,
	["-I", host, "-L", host, "-Xlinker", "-rpath", "-Xlinker", host],
);

test("the engine boundary catches imports, native types and indirect calls but ignores comments and strings", () => {
	expect(
		scan
			.run([
				"--control",
				`// import YENKit
let message = "yen_init"
#if DEBUG
import YenVTDebug
#endif
import YENKit
let callback = yen_app_key
let surface: yen_surface_t? = nil`,
			])
			.trim()
			.split("\n"),
	).toEqual(["YenVTDebug", "YENKit", "yen_app_key", "yen_surface_t"]);
});

test("product Swift files use the Swift engine interface", () => {
	for (const root of [
		"yen-app/inherited/macos/Sources",
		"yen-terminal/overlays/macos/Sources",
	]) {
		const files = readdirSync(root, { recursive: true, encoding: "utf8" })
			.filter((f) => f.endsWith(".swift") && !f.startsWith("YEN/"))
			.map((f) => join(root, f));
		expect(files.length).toBeGreaterThan(0);
		expect(scan.run(files).trim()).toBe(`parsed ${files.length}`);
	}
});

test("surface views do not expose the native handle type", () => {
	const root = "yen-app/inherited/macos/Sources/YEN/Surface View";
	const files = readdirSync(root, { recursive: true, encoding: "utf8" })
		.filter((file) => file.endsWith(".swift"))
		.map((file) => join(root, file));
	expect(files.length).toBeGreaterThan(0);
	const results = scan.run(files).trim().split("\n");
	expect(results.pop()).toBe(`parsed ${files.length}`);
	expect(results.filter((line) => line.endsWith(" yen_surface_t"))).toEqual([]);
});
