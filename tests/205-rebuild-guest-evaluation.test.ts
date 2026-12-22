import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalJsonl } from "../scripts/lib/rebuild-data";
import {
	evaluationFindings,
	GST_ROWS,
	GUEST_RECORD,
	type GuestContext,
	type GuestRecord,
	guestRows,
	privateTokenFindings,
	refusePrivate,
} from "../scripts/rebuild/17-guest-evaluation";
import {
	kickstartScript,
	setupScript,
	validInstanceName,
} from "../scripts/rebuild/18-guest-setup";

// The disposable macOS guest evaluation (_docs/16-rebuild.md → Disposable
// macOS guest) is a hand-measured record that answered whether a guest can
// run YEN. Its script also holds the private token scan that every guest run
// uses on what it records.

const root = process.cwd();
const text = readFileSync(join(root, GUEST_RECORD), "utf8");
const record = JSON.parse(text) as GuestRecord;
// Fixed names stand in for the machine and the SSH target, so the controls do
// not depend on who runs the suite.
const ctx: GuestContext = {
	privacy: { userNames: ["fixtureuser"], hostNames: ["fixturehost"] },
	forbid: ["sshfixture"],
};

describe("the committed guest evaluation", () => {
	test("passes, and gives its rows byte for byte", () => {
		expect(evaluationFindings(text, ctx)).toEqual([]);
		expect(canonicalJsonl(guestRows(record))).toBe(
			readFileSync(join(root, GST_ROWS), "utf8"),
		);
	});
});

describe("the private token scan of every guest record", () => {
	test("names each private token, whatever the words around it", () => {
		const tokens: [string, string][] = [
			["reached studio-mini.local", "host name"],
			["ran on fixturehost", "host name"],
			["guest at 10.0.0.12", "IP address"],
			["fd7a:115c:a1e0:ab12:4843:cd96:6258:b240", "IP address"],
			["signed in as sshfixture", "forbidden name"],
			["owner fixtureuser", "user name"],
			["ssh someone@buildbox", "user at host"],
			["wrote /home/fixtureuser/Library", "home path"],
			["password: hunter22", "password value"],
		];
		for (const [said, problem] of tokens)
			expect([
				said,
				privateTokenFindings(said, ctx).map((f) => f.problem),
			]).toEqual([said, expect.arrayContaining([problem])]);
	});

	test("stops the record before it is written, and keeps it only in the scratch file", () => {
		const dir = mkdtempSync(join(tmpdir(), "yen-205-"));
		const kept = join(dir, "rejected.json");
		try {
			refusePrivate('{"said":"nothing private"}\n', ["sshfixture"], kept);
			expect(existsSync(kept)).toBe(false);
			const named = '{"said":"signed in as sshfixture"}\n';
			const refuse = () => refusePrivate(named, ["sshfixture"], kept);
			expect(refuse).toThrow("forbidden name");
			expect(refuse).not.toThrow("sshfixture");
			expect(readFileSync(kept, "utf8")).toBe(named);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("guest setup scripts keep the guest password inside the guest", () => {
	// A line that could send the password to output: an echo or printf of the
	// variable that is not piped straight into sudo, or the file read to stdout.
	function leaks(script: string): string[] {
		return script.split("\n").filter((line) => {
			const printsVar =
				/(echo|printf)[^|]*\$p\b/.test(line) && !/\|\s*sudo -S/.test(line);
			const catsFile = /cat\s+"?\$HOME\/password"?\s*($|[;|>])/.test(
				line.replace(/\$\(cat "\$HOME\/password"\)/, ""),
			);
			return printsVar || catsFile || /set -x/.test(line);
		});
	}

	test("both scripts turn off tracing and never print the password", () => {
		for (const script of [setupScript(), kickstartScript()]) {
			expect(script.startsWith("set +x\n")).toBe(true);
			expect(leaks(script)).toEqual([]);
		}
	});

	test("the leak check catches a script that prints the password", () => {
		expect(leaks('echo "$p"')).toEqual(['echo "$p"']);
		expect(leaks('cat "$HOME/password"')).toEqual(['cat "$HOME/password"']);
		expect(leaks("set -x")).toEqual(["set -x"]);
	});
});

describe("guest setup instance names", () => {
	test("a plain Lima name passes, and a name that could run as shell on the host fails", () => {
		for (const name of ["yen-rebuild", "yen-rebuild-run", "a1_b2"])
			expect(validInstanceName(name)).toBe(true);
		for (const name of [
			"",
			"yen rebuild",
			"yen;id",
			"yen$(id)",
			"yen`id`",
			"'yen'",
			"-yen",
			"yen\nid",
			"../yen",
		])
			expect(validInstanceName(name)).toBe(false);
	});
});
