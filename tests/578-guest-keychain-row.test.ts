import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Steps } from "../scripts/rebuild/lib/guest-rows";
import {
	compileProbe,
	guardSource,
	judgeKeychain,
	KEYCHAIN_CONTROL,
	keychainJob,
	keychainSteps,
	SERVICE,
} from "../scripts/rebuild/lib/guest-rows-keychain";

// A Cursor key that stays in the Keychain after Disconnect is a credential the
// user believes is gone. Only a real Keychain can show that, and a test must
// never write to the one of the Mac that runs it, so a guest run does. Here the
// probe is compiled from the app's sources and only its request mode runs,
// which never reaches the key store.

const root = join(import.meta.dir, "..");
let work = "";
let probe = "";
beforeAll(() => {
	work = realpathSync(mkdtempSync(join(tmpdir(), "yen-keychain-")));
	probe = compileProbe(root, work);
}, 180_000);
afterAll(() => rmSync(work, { recursive: true, force: true }));

const REQUESTS = [
	"request=POST https://api2.cursor.sh/auth/exchange_user_api_key bearer=key cookie=none",
	"request=POST https://api2.cursor.sh/aiserver.v1.DashboardService/GetCurrentPeriodUsage bearer=session cookie=none",
	"request=POST https://api2.cursor.sh/aiserver.v1.DashboardService/GetSandUsageStatus bearer=session cookie=none",
];

describe("the probe", () => {
	test("carries the app's identifier and sends the app's own requests", () => {
		const r = spawnSync(probe, ["requests", "key_test_0000"], {
			encoding: "utf8",
		});
		expect(r.status, r.stderr).toBe(0);
		const lines = r.stdout.trim().split("\n");
		expect(lines[0]).toBe("bundle=com.yenchat.yen");
		expect(lines.filter((l) => l.startsWith("request=")).sort()).toEqual(
			[...REQUESTS].sort(),
		);
		expect(lines.at(-1)).toBe("done=requests");
		expect(r.stdout).not.toContain("key_test_0000");
	});

	test("refuses every mode that could reach the key store of a real Mac", () => {
		// A name that is no mode: were the refusal gone, this would do nothing.
		const r = spawnSync(probe, ["no-such-mode"], { encoding: "utf8" });
		expect(r.stdout).toBe("machine=not a guest\n");
		expect(r.status).toBe(3);
	});

	test("does not compile without the app's test-host check", () => {
		const app = readFileSync(
			join(root, "yen-terminal/overlays/macos/Sources/App/AppDelegate.swift"),
			"utf8",
		);
		expect(guardSource(app)).toContain("XCTestBundlePath");
		expect(() => guardSource("import Foundation\n")).toThrow("missing");
	});
});

const look = (name: string, there: boolean) => ({
	[`${name}_exit`]: there ? "0" : "44",
	[`${name}_items`]: there ? "1" : "0",
	[`${name}_switch`]: there ? "1" : "none",
});
const connected = `${REQUESTS.join(";")};connected=true;meters=2;message=none;done=connect`;
const GOOD: Record<string, string> = {
	...look("before", false),
	...look("refused", false),
	...look("saved", true),
	...look("disconnected", false),
	...look("reset", false),
	...look("planted", true),
	...look("planted_disconnected", true),
	item_class: "genp",
	item_service: "com.yenchat.yen.token-usage",
	item_account: "cursor-plan",
	neighbor_exit: "0",
	job: "done",
	said_refuse: `${REQUESTS[0]};connected=false;meters=0;message=Cursor rejected the key.`,
	said_connect: connected,
	said_refresh: connected,
	said_disconnect: "connected=false;meters=0;message=none;done=disconnect",
	said_again: connected,
	said_reset: "removed=true;done=reset",
	said_last:
		"connected=true;meters=0;message=Unlock the Keychain and try disconnecting again.;done=disconnect",
};
const failing = (change: Record<string, string> = {}) => {
	const steps: Steps = { "rr-keychain": { ...GOOD, ...change } };
	return judgeKeychain(steps)
		.filter((f) => !f.holds)
		.map((f) => f.fact);
};

describe("the judge of the Keychain run", () => {
	test("accepts a key that is saved, read back and removed", () => {
		expect(SERVICE).toBe("com.yenchat.yen.token-usage");
		expect(failing()).toEqual([]);
	});

	test("refuses the run that skips each delete", () => {
		expect(
			failing({
				...look("disconnected", true),
				...look("reset", true),
				said_disconnect: "skipped",
				said_reset: "skipped",
				said_last: "skipped",
			}),
		).toEqual(KEYCHAIN_CONTROL);
	});

	test.each<[string, Record<string, string>, string]>([
		[
			"an item left by Disconnect",
			{ disconnected_exit: "0" },
			"disconnect-removes",
		],
		["a second item left by Reset", { reset_items: "1" }, "reset-removes"],
		["a switch left on", { disconnected_switch: "1" }, "disconnect-removes"],
		["an unread look", { disconnected_exit: "" }, "disconnect-removes"],
		[
			"a menu that calls a refused delete done",
			{ said_last: "connected=false;meters=0;message=none;done=disconnect" },
			"refused-delete-is-told",
		],
		[
			"a refused key that is stored",
			look("refused", true),
			"refused-key-not-stored",
		],
		[
			"a verify copy's item that is gone",
			{ neighbor_exit: "44" },
			"neighbor-kept",
		],
		[
			"another item name",
			{ item_service: "com.yenchat.other" },
			"key-saved-as-one-item",
		],
		["2 items", { saved_items: "2" }, "key-saved-as-one-item"],
		[
			"a home that held the item before",
			look("before", true),
			"nothing-before",
		],
		["a job that was cut", { job: "" }, "nothing-before"],
	])("refuses %s", (_, change, fact) => {
		expect(failing(change)).toEqual([fact]);
	});

	test("refuses a saved key that is not sent again", () => {
		const other = connected.replace("bearer=key", "bearer=other");
		expect(failing({ said_refresh: other })).toEqual([
			"key-read-back",
			"one-address-no-cookie",
		]);
	});

	test.each([
		[
			"another address",
			["https://api2.cursor.sh/auth", "https://example.com/auth"],
		],
		[
			"a look-alike address",
			[
				"https://api2.cursor.sh/auth",
				"https://api2.cursor.sh.example.com/auth",
			],
		],
		["a cookie", ["cookie=none", "cookie=sent"]],
	])("refuses %s", (_, [from = "", to = ""]) => {
		expect(failing({ said_again: connected.replace(from, to) })).toEqual([
			"one-address-no-cookie",
		]);
	});
});

describe("the guest job", () => {
	test("is valid shell, and the control runs no delete", () => {
		for (const control of [false, true])
			for (const text of [
				keychainJob(control),
				...keychainSteps("a".repeat(64), control).map((s) => s.script),
			])
				expect(spawnSync("/bin/sh", ["-n"], { input: text }).status).toBe(0);
		const deletes = /probe" (?:disconnect|reset) /g;
		expect(keychainJob(false).match(deletes)).toHaveLength(3);
		expect(keychainJob(true).match(deletes)).toBeNull();
	});

	test("asks `security` for no secret, because that opens a prompt", () => {
		expect(keychainJob(false)).not.toMatch(/find-generic-password[^\n]* -[wg]/);
		expect(keychainJob(false)).not.toMatch(/dump-keychain[^\n]* -d/);
	});
});
