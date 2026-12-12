// The live IDE fixture's message for a call that had to succeed: it names the
// exit status, the signal and the spawn error, so a failure under load says
// why even when the command printed nothing.

import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { failureText } from "./fixtures/ide-live";

describe("failureText", () => {
	test("names a spawn error when nothing ran", () => {
		const r = spawnSync("/nonexistent/yen-275", [], { encoding: "utf8" });
		const text = failureText(["lsp", "trust"], r);
		expect(text).toStartWith("lsp trust: status=null");
		expect(text).toContain("error=ENOENT");
		expect(text).not.toContain("undefined");
	});

	test("names the signal of a killed command", () => {
		const r = spawnSync("/bin/sh", ["-c", "kill -TERM $$"], {
			encoding: "utf8",
		});
		expect(failureText(["x"], r)).toStartWith("x: status=null signal=SIGTERM");
	});

	test("names a timeout and keeps what was printed", () => {
		const r = spawnSync("/bin/sh", ["-c", "echo said; sleep 5"], {
			encoding: "utf8",
			timeout: 200,
		});
		const text = failureText(["y"], r);
		expect(text).toContain("signal=SIGTERM");
		expect(text).toContain("error=ETIMEDOUT");
		expect(text).toContain("said");
	});

	test("names the exit status and the output of a failed command", () => {
		const r = spawnSync("/bin/sh", ["-c", "echo no >&2; exit 3"], {
			encoding: "utf8",
		});
		expect(failureText(["z"], r)).toBe("z: status=3 signal=null\nno\n");
	});
});
