import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JSDOM } from "jsdom";
import { swiftBlock } from "./fixtures/swift-block";

// The application menu items YEN adopts from Ghostty: the menu file the app
// loads, and the app delegate's own code, run with a stand-in for the workspace.
const repoRoot = process.cwd();
const app = "yen-terminal/overlays/macos/Sources/App";
const xib = new JSDOM(
	readFileSync(join(repoRoot, app, "MainMenu.xib"), "utf8"),
	{ contentType: "text/xml" },
).window.document;

const APP_DELEGATE = xib
	.querySelector('customObject[customClass="AppDelegate"]')
	?.getAttribute("id");

function appMenuItems(): Element[] {
	const menu = xib.querySelector('menu[systemMenu="apple"] > items');
	return [...(menu?.children ?? [])];
}

function appMenuItem(title: string): Element {
	const found = appMenuItems().filter(
		(item) => item.getAttribute("title") === title,
	);
	expect(found, title).toHaveLength(1);
	return found[0] as Element;
}

/** The selector an item sends and the object it goes to. */
function action(item: Element) {
	const node = item.querySelector(":scope > connections > action");
	return {
		selector: node?.getAttribute("selector"),
		target: node?.getAttribute("target"),
	};
}

describe("Secure Keyboard Entry", () => {
	test("has the name macOS and Ghostty use", () => {
		expect(action(appMenuItem("Secure Keyboard Entry"))).toEqual({
			selector: "toggleSecureInput:",
			target: APP_DELEGATE,
		});
	});
});

const ASK = "@IBAction func setAsDefaultTerminal(_ sender: NSMenuItem)";
const VALIDATE = "func validateMenuItem(_ item: NSMenuItem) -> Bool";
const shipped = (head: string) =>
	`${head} ${swiftBlock(readFileSync(join(repoRoot, app, "AppDelegate.swift"), "utf8"), head)}`;

const program = () => `
import AppKit
import OSLog
import UniformTypeIdentifiers

struct Refusal: LocalizedError { let errorDescription: String? = "refused" }
final class NSWorkspace {
    static let shared = NSWorkspace()
    var defaultTerminal: URL?, refuses = false
    func setDefaultApplication(at url: URL, toOpen type: UTType, completion: @escaping (Error?) -> Void) {
        print("asked:", url == Bundle.main.bundleURL ? "this app" : url.path, "for", type.identifier)
        if !refuses { defaultTerminal = url }
        completion(refuses ? Refusal() : nil)
    }
}
extension Notification.Name {
    static let yenLayoutStatusToast = Self("toast")
    static let yenLayoutStatusMessageKey = "message"
    static let yenLayoutStatusWindowNumberKey = "window"
    static let yenLayoutStatusSeverityKey = "severity"
}
enum LayoutStatusSeverity: String { case error }
final class TerminalWindow: NSWindow {}

final class AppDelegate: NSObject, NSMenuItemValidation {
    static let logger = Logger(subsystem: "test", category: "test")
    static func terminalToastHostWindowNumber() -> Int? { 7 }
    let undoManager = UndoManager()
    @objc func floatOnTop(_ sender: Any?) {}
    @objc func useAsDefault(_ sender: Any?) {}
    @objc func undo(_ sender: Any?) {}
    @objc func redo(_ sender: Any?) {}
    ${shipped(ASK)}
    ${shipped(VALIDATE)}
}

let delegate = AppDelegate()
let item = NSMenuItem(title: "", action: #selector(AppDelegate.setAsDefaultTerminal(_:)), keyEquivalent: "")
var shown = false
let watch = NotificationCenter.default.addObserver(forName: .yenLayoutStatusToast, object: nil, queue: nil) { note in
    let info = note.userInfo ?? [:]
    print(info["severity"] ?? "", "in window \\(info["window"] ?? ""):", info["message"] ?? "")
    shown = true
}
print("enabled:", delegate.validateMenuItem(item))
delegate.setAsDefaultTerminal(item)
print("enabled:", delegate.validateMenuItem(item))
NSWorkspace.shared.refuses = true
delegate.setAsDefaultTerminal(item)
let end = Date(timeIntervalSinceNow: 50)
while !shown && Date() < end { RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.01)) }
`;

describe("Make YEN the Default Terminal", () => {
	test("follows Secure Keyboard Entry, as in Ghostty, and reaches the app delegate", () => {
		const item = appMenuItem("Make YEN the Default Terminal");

		expect(action(item)).toEqual({
			selector: "setAsDefaultTerminal:",
			target: APP_DELEGATE,
		});
		expect(item.previousElementSibling).toBe(
			appMenuItem("Secure Keyboard Entry"),
		);
		expect(item.hasAttribute("keyEquivalent")).toBe(false);
	});

	test("asks macOS to open Unix executables with this app, shows a refusal, and is dimmed once this app is the default", () => {
		const dir = mkdtempSync(join(tmpdir(), "yen-246-menu-"));
		try {
			const main = join(dir, "main.swift");
			writeFileSync(main, program());
			const built = spawnSync(
				"/usr/bin/xcrun",
				[
					...["swiftc", "-swift-version", "5"],
					...["-module-cache-path", join(dir, "modules")],
					...["-o", join(dir, "program"), main],
				],
				{ encoding: "utf8" },
			);
			expect(built.status, built.stderr).toBe(0);
			const ran = spawnSync(join(dir, "program"), [], {
				encoding: "utf8",
				timeout: 60_000,
			});
			expect(ran.stdout.trim().split("\n"), ran.stderr).toEqual([
				"enabled: true",
				"asked: this app for public.unix-executable",
				"enabled: false",
				"asked: this app for public.unix-executable",
				"error in window 7: YEN could not become the default terminal: refused",
			]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}, 180_000);

	test("claims a type the app declares it can open as a shell", () => {
		const plist = new JSDOM(
			readFileSync(
				join(repoRoot, "yen-app/inherited/macos/YEN-Info.plist"),
				"utf8",
			),
			{ contentType: "text/xml" },
		).window.document;
		const types = [...plist.querySelectorAll("dict")].filter((dict) =>
			[...dict.children].some(
				(node) =>
					node.tagName === "key" &&
					node.textContent === "CFBundleTypeRole" &&
					node.nextElementSibling?.textContent === "Shell",
			),
		);

		expect(types).toHaveLength(1);
		expect(types[0]?.textContent).toContain("public.unix-executable");
	});
});

describe("the Window menu", () => {
	test("keeps Return To Default Size in the group of the pane size items", () => {
		const items = [
			...(xib.querySelector('menu[systemMenu="window"] > items')?.children ??
				[]),
		];
		const groups: string[][] = [[]];
		for (const item of items) {
			if (item.getAttribute("isSeparatorItem") === "YES") groups.push([]);
			else groups.at(-1)?.push(item.getAttribute("title") ?? "");
		}
		const group = groups.find((g) => g.includes("Return To Default Size"));
		expect(group?.slice(-2)).toEqual(["Resize Pane", "Return To Default Size"]);
	});
});
