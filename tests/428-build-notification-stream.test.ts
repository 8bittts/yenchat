import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { swiftBlock } from "./fixtures/swift-block";

// The build notification stream (`com.yenchat.yen.buildNotification`) has one
// machine-wide observer. Its delivery feeds both the managed notification
// (banner, the one alert sound, the click that focuses `surface_id`) and the
// Tab Sidebar's 120-second build status. The senders are shell scripts, so only
// a text check proves that both sides use one name. TabSidebarMetadataTests
// proves the store.

const repoRoot = process.cwd();
const macos = join(repoRoot, "yen-terminal/overlays/macos");
const read = (rel: string) => readFileSync(join(macos, rel), "utf8");

const app = read("Sources/App/AppDelegate+Build.swift");
const store = read(
	"Sources/Features/TabSidebar/TabSidebarBuildStatusStore.swift",
);

function gitGrep(pattern: string): string[] {
	const r = spawnSync(
		"git",
		["grep", "-n", "-F", pattern, "--", "yen-terminal/overlays/macos/Sources"],
		{ cwd: repoRoot, encoding: "utf8" },
	);
	return r.stdout.split("\n").filter(Boolean);
}

describe("one observer for the build notification stream", () => {
	test("only the app delegate observes the name", () => {
		expect(gitGrep("yenBuildNotification").map((l) => l.split(":")[0])).toEqual(
			[
				"yen-terminal/overlays/macos/Sources/App/AppDelegate+Build.swift",
				"yen-terminal/overlays/macos/Sources/YEN/YENCustomNotifications.swift",
			],
		);
		expect(app.match(/addObserver\(/g)?.length).toBe(1);
		expect(store).not.toContain("DistributedNotificationCenter");
		expect(store).not.toContain("addObserver");
	});

	test("the one delivery feeds the notification and the sidebar status", () => {
		const handler = swiftBlock(
			app,
			"@objc private func handleBuildNotification(",
		);
		expect(handler).toContain(
			'handleServiceNotification(notification, service: .build, fallbackTitle: "YEN Terminal")',
		);
		expect(handler).toContain(
			"TabSidebarBuildStatusStore.shared.record(notification)",
		);
	});

	test("each tool that posts the stream uses the name the app observes", () => {
		const name = "com.yenchat.yen.buildNotification";
		expect(read("Sources/YEN/YENCustomNotifications.swift")).toContain(
			`static let build = "${name}"`,
		);
		for (const rel of [
			".claude/hooks/notify-complete.sh",
			"scripts/lib/zip-notify.sh",
		])
			expect(readFileSync(join(repoRoot, rel), "utf8"), rel).toContain(
				`"${name}", payload`,
			);
	});

	test("the owner doc states the stream's contract", () => {
		const doc = readFileSync(
			join(repoRoot, "_docs/13-desktop-features.md"),
			"utf8",
		);
		const start = doc.indexOf("## Build Notification Stream");
		expect(start).toBeGreaterThan(0);
		const section = doc.slice(start, doc.indexOf("\n## ", start + 1));
		for (const term of [
			"`com.yenchat.yen.buildNotification`",
			"`object`",
			"`schema_version`",
			"`service`",
			"`surface_id`",
			".claude/hooks/notify-complete.sh",
			"scripts/lib/zip-notify.sh",
			"120 seconds",
		])
			expect(section, term).toContain(term);
	});
});
