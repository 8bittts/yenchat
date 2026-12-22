import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Runs the shipped questions before a quit and before Restart to Update.
// A quit keeps the sessions of open panes, while closing a window ends them, so
// the review must leave every window open: the question names only the process
// a quit would kill. Restart to Update ends the same processes, so it asks the
// same question, and it asks before Sparkle may install: a Cancel then leaves
// the downloaded update ready.

const macos = join(process.cwd(), "yen-terminal/overlays/macos/Sources");
const read = (path: string) => readFileSync(path, "utf8");
const delegate = read(join(macos, "App/AppDelegate.swift"));
const controller = read(join(macos, "Features/Update/UpdateController.swift"));
const viewModel = read(
	join(
		process.cwd(),
		"yen-app/inherited/macos/Sources/Features/Update/UpdateViewModel.swift",
	),
);
const root = mkdtempSync(join(tmpdir(), "yen-quit-review-"));
const binary = join(root, "review");
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** The source from `from` up to and including the first `to` after it. */
function part(source: string, from: string, to: string): string {
	const start = source.indexOf(from);
	const end = source.indexOf(to, start);
	expect(start, from).toBeGreaterThanOrEqual(0);
	expect(end, to).toBeGreaterThan(start);
	return source.slice(start, end + to.length);
}

// The stand-in class has the header of the real one, so the compiler applies
// the same actor rules to the shipped methods as in the app.
const header = delegate.match(/^(?:@.*\n)*class AppDelegate:[^{]*\{/m);

beforeAll(() => {
	expect(header).not.toBeNull();
	const main = join(root, "main.swift");
	const asks = "    var askBeforeRestart";
	writeFileSync(
		main,
		`
import AppKit
import UserNotifications

// Sparkle's types, as far as the update state names them.
final class SUAppcastItem { let displayVersionString = "2.001" }
final class SPUUpdatePermissionRequest {}
final class SUUpdatePermissionResponse {}
enum SPUUserUpdateChoice { case install, dismiss }
${part(viewModel, "enum UpdateState: Equatable {", "\n}\n")}

struct Pane {
    let id = UUID()
    let needsConfirmQuit: Bool
    let kept: Bool
}

final class FakeWindow {
    var isOpen = true
    var windowController: AnyObject?
    func close() { isOpen = false }
}

final class BaseTerminalController {
    let window: FakeWindow? = FakeWindow()
    let surfaceTree: [Pane]
    static var answers: [NSApplication.ModalResponse] = []
    static var asked = 0
    init(_ panes: [Pane]) {
        surfaceTree = panes
        window?.windowController = self
    }
    func windowCanBeClosedWithoutConfirmation() -> Bool { !surfaceTree.contains { $0.needsConfirmQuit } }
    @MainActor func confirmCloseAsync(
        messageText: String, informativeText: String, confirmButtonTitle: String
    ) async -> NSApplication.ModalResponse? {
        Self.asked += 1
        return Self.answers.removeFirst()
    }
}

final class NSApplication {
    typealias ModalResponse = AppKit.NSApplication.ModalResponse
    typealias TerminateReply = AppKit.NSApplication.TerminateReply
    static let shared = NSApplication()
    var windows: [FakeWindow] = []
    var replies: [Bool] = []
    @MainActor func reply(toApplicationShouldTerminate answer: Bool) { replies.append(answer) }
}
let NSApp = NSApplication.shared

final class NSAlert {
    static var choice = NSApplication.ModalResponse.alertFirstButtonReturn
    static var shown = 0
    static func reviewWindowsAlert(messageText: String) -> NSAlert { NSAlert() }
    func runModal() -> NSApplication.ModalResponse { Self.shown += 1; return Self.choice }
}

enum PersistentSessions {
    static func quitKillsProcess(needsConfirmQuit: Bool, paneID: UUID) -> Bool {
        needsConfirmQuit && !NSApp.windows.contains {
            ($0.windowController as? BaseTerminalController)?.surfaceTree.contains { $0.id == paneID && $0.kept } == true
        }
    }
}

final class ViewModel { var state = UpdateState.idle }
enum UpdateAction { case checkNow, download, cancel, restart, tryAgain }
enum Kind { case ready, installing, other }
struct SettingsModel { let kind: Kind }

final class UpdateController {
    let viewModel = ViewModel()
    let fixtureActive = false
    var shouldTerminateWithoutWarning: Bool { viewModel.state.shouldTerminateWithoutWarning }
    var settingsModel: SettingsModel {
        guard case let .installing(update) = viewModel.state else { return SettingsModel(kind: .other) }
        return SettingsModel(kind: update.appcastItem == nil ? .installing : .ready)
    }
    func performFixture(_ action: UpdateAction) {}
    func startCheck(fromMenu: Bool) {}
    func press(_ action: UpdateAction) { perform(action) }
${controller.includes(asks) ? part(controller, asks, "\n    }\n") : ""}
${part(controller, "    private func perform(_ action: UpdateAction)", "\n    private func stateChanged(").replace(/\n {4}private func stateChanged\($/, "")}
}

final class Engine {
    var asksToConfirm = true
    var needsConfirmQuit: Bool {
        asksToConfirm && NSApp.windows.contains {
            ($0.windowController as? BaseTerminalController)?.surfaceTree.contains { $0.needsConfirmQuit } == true
        }
    }
}

protocol YENAppDelegate: AnyObject {}
${header?.[0]}
    static var shared: AppDelegate?
    let updateController = UpdateController()
    let yen = Engine()
${part(delegate, "    func applicationShouldTerminate(_ sender: NSApplication)", "\n    }\n")}
}
${part(delegate, "// MARK: - Termination Flow", "\n}\n")}

struct Plan: Decodable {
    var windows: [[String]]
    var answers: [String]
    var review: String?
    var neverAsk: Bool?
    var steps: [String]
}
let plan = try JSONDecoder().decode(Plan.self, from: Data(CommandLine.arguments[1].utf8))
let controllers = plan.windows.map { panes in
    BaseTerminalController(panes.map { Pane(needsConfirmQuit: $0 != "idle", kept: $0 == "kept") })
}
NSApp.windows = controllers.map { $0.window! }
BaseTerminalController.answers = plan.answers.map { $0 == "yes" ? .alertFirstButtonReturn : .alertSecondButtonReturn }
NSAlert.choice = ["review": .alertFirstButtonReturn, "terminate": .alertSecondButtonReturn][plan.review ?? "review"] ?? .alertThirdButtonReturn

let app = AppDelegate()
AppDelegate.shared = app
app.yen.asksToConfirm = plan.neverAsk != true
var installs = 0
var quits: [String] = []
@MainActor func quit() {
    switch app.applicationShouldTerminate(NSApp) {
    case .terminateNow: quits.append("now")
    case .terminateLater: quits.append("later")
    default: quits.append("cancelled")
    }
}
// The update is downloaded, and Sparkle waits for its answer. It installs on
// that answer and asks YEN to quit.
app.updateController.viewModel.state = .installing(.init(
    appcastItem: SUAppcastItem(), retryTerminatingApplication: { installs += 1; Task { @MainActor in quit() } }))
for step in plan.steps {
    if step == "restart" { app.updateController.press(.restart) } else { quit() }
    try? await Task.sleep(for: .milliseconds(100))
}
let result: [String: Any] = [
    "asked": BaseTerminalController.asked,
    "reviews": NSAlert.shown,
    "open": controllers.filter { $0.window!.isOpen }.count,
    "replies": NSApp.replies,
    "quits": quits,
    "installs": installs,
    "ready": app.updateController.settingsModel.kind == .ready,
]
print(String(decoding: try JSONSerialization.data(withJSONObject: result), as: UTF8.self))
`,
	);
	const built = spawnSync(
		"/usr/bin/xcrun",
		[
			"swiftc",
			"-swift-version",
			"5",
			"-module-cache-path",
			join(root, "modules"),
			"-o",
			binary,
			main,
		],
		{ encoding: "utf8" },
	);
	expect(built.status, built.stderr).toBe(0);
}, 300_000);

interface Plan {
	/** The panes of each window: `busy` dies with YEN, `kept` runs in a session. */
	windows: ("busy" | "kept" | "idle")[][];
	/** The answers to "Quit YEN?", in order. */
	answers?: ("yes" | "no")[];
	/** The choice in the question for several windows. */
	review?: "review" | "terminate" | "cancel";
	neverAsk?: boolean;
	steps: ("restart" | "quit")[];
}

function run(plan: Plan) {
	const ran = spawnSync(binary, [JSON.stringify({ answers: [], ...plan })], {
		encoding: "utf8",
	});
	expect(ran.status, ran.stderr).toBe(0);
	return JSON.parse(ran.stdout);
}

describe("reviewing windows before a quit", () => {
	const quit = (...answers: ("yes" | "no")[]) =>
		run({ windows: answers.map(() => ["busy"]), answers, steps: ["quit"] });

	test("quits with every window still open when each answer is yes", () => {
		expect(quit("yes", "yes")).toMatchObject({
			asked: 2,
			open: 2,
			replies: [true],
		});
	});

	test("changes nothing when a later answer is Cancel", () => {
		expect(quit("yes", "no", "yes")).toMatchObject({
			asked: 2,
			open: 3,
			replies: [false],
		});
	});
});

describe("Restart to Update", () => {
	const installed = { installs: 1, quits: ["now"], ready: false, replies: [] };
	const untouched = { installs: 0, quits: [], ready: true, replies: [] };

	test("asks once before it ends a running program, then installs", () => {
		expect(
			run({ windows: [["busy"]], answers: ["yes"], steps: ["restart"] }),
		).toEqual({ ...installed, asked: 1, reviews: 0, open: 1 });
	});

	test("leaves the update ready after a Cancel, and asks again at the next press", () => {
		const windows: Plan["windows"] = [["kept", "busy"]];
		expect(run({ windows, answers: ["no"], steps: ["restart"] })).toEqual({
			...untouched,
			asked: 1,
			reviews: 0,
			open: 1,
		});
		expect(
			run({ windows, answers: ["no", "yes"], steps: ["restart", "restart"] }),
		).toEqual({ ...installed, asked: 2, reviews: 0, open: 1 });
	});

	test("offers the review of several windows, with each of its answers", () => {
		const windows: Plan["windows"] = [["busy"], ["busy"], ["kept"]];
		const press = (plan: Partial<Plan>) =>
			run({ windows, steps: ["restart"], ...plan });
		expect(press({ review: "review", answers: ["yes", "yes"] })).toEqual({
			...installed,
			asked: 2,
			reviews: 1,
			open: 3,
		});
		expect(press({ review: "review", answers: ["yes", "no"] })).toEqual({
			...untouched,
			asked: 2,
			reviews: 1,
			open: 3,
		});
		expect(press({ review: "terminate" })).toEqual({
			...installed,
			asked: 0,
			reviews: 1,
			open: 3,
		});
		expect(press({ review: "cancel" })).toEqual({
			...untouched,
			asked: 0,
			reviews: 1,
			open: 3,
		});
	});

	test("asks nothing when no program would end or YEN is set not to ask", () => {
		const quiet = { ...installed, asked: 0, reviews: 0 };
		expect(
			run({ windows: [["kept"], ["idle"]], steps: ["restart"] }),
		).toMatchObject(quiet);
		expect(run({ windows: [], steps: ["restart"] })).toMatchObject(quiet);
		expect(
			run({ windows: [["busy"]], neverAsk: true, steps: ["restart"] }),
		).toMatchObject(quiet);
	});
});

test("a quit that installs a downloaded update asks once", () => {
	expect(
		run({ windows: [["busy"]], answers: ["yes"], steps: ["quit"] }),
	).toEqual({
		asked: 1,
		reviews: 0,
		open: 1,
		replies: [true],
		quits: ["later"],
		installs: 0,
		ready: true,
	});
});
