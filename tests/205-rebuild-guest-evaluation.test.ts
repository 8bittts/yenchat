import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, canonicalJsonl } from "../scripts/lib/rebuild-data";
import {
	derivedVerdict,
	evaluationFindings,
	GST_ROWS,
	GUEST_RECORD,
	type GuestContext,
	type GuestRecord,
	guestRows,
	REQUIRED_CAPABILITIES,
} from "../scripts/rebuild/17-guest-evaluation";
import {
	kickstartScript,
	setupScript,
	validInstanceName,
} from "../scripts/rebuild/18-guest-setup";

// The disposable macOS guest evaluation (_docs/16-rebuild.md → Disposable
// macOS guest) is a hand-measured record. It must pass its validator, derive
// the committed GST rows byte for byte, and each negative control below must
// fail for its own reason, so a validator that passes everything cannot hide.

const root = process.cwd();
const text = readFileSync(join(root, GUEST_RECORD), "utf8");
const record = JSON.parse(text) as GuestRecord;
// Fixed names stand in for the machine and the SSH target, so the controls do
// not depend on who runs the suite.
const ctx: GuestContext = {
	privacy: { userNames: ["fixtureuser"], hostNames: ["fixturehost"] },
	forbid: ["sshfixture"],
};

function mutate(change: (copy: GuestRecord) => void): string {
	const copy = structuredClone(record);
	change(copy);
	return canonicalJson(copy);
}

function problems(candidate: string): string[] {
	return evaluationFindings(candidate, ctx).map(
		(f) => `${f.where}: ${f.problem}`,
	);
}

function withObserved(extra: string): string {
	return mutate((copy) => {
		const first = copy.capabilities[0];
		if (first) first.observed = `${first.observed} ${extra}`;
	});
}

describe("committed guest evaluation", () => {
	test("the record passes and is canonical", () => {
		expect(problems(text)).toEqual([]);
	});

	test("the record reports every required capability once", () => {
		const ids = record.capabilities.map((cap) => cap.id).sort();
		expect(ids).toEqual([...REQUIRED_CAPABILITIES].sort());
	});

	test("the GST rows regenerate byte for byte", () => {
		const committed = readFileSync(join(root, GST_ROWS), "utf8");
		expect(canonicalJsonl(guestRows(record))).toBe(committed);
	});
});

describe("negative controls", () => {
	test("a missing capability fails", () => {
		const candidate = mutate((copy) => {
			copy.capabilities = copy.capabilities.filter(
				(cap) => cap.id !== "gui-session",
			);
		});
		expect(problems(candidate)).toContain("capability gui-session: missing");
	});

	test("a capability with no result field fails", () => {
		const candidate = mutate((copy) => {
			const cap = copy.capabilities.find((c) => c.id === "app-window");
			if (cap) (cap as { result?: unknown }).result = undefined;
		});
		expect(problems(candidate)).toContain(
			"capability app-window: unknown result",
		);
	});

	test("a capability not tried but labeled executed fails", () => {
		const candidate = mutate((copy) => {
			const cap = copy.capabilities[0];
			if (cap) {
				cap.result = "not-tried";
				cap.evidence = "executed";
			}
		});
		expect(problems(candidate).join("\n")).toContain(
			"a capability not tried is unverified",
		);
	});

	test("a missing measurement fails", () => {
		const candidate = mutate((copy) => {
			(copy as Record<string, unknown>).measurements = undefined;
		});
		expect(problems(candidate)).toContain("measurements: missing field");
	});

	test("a verdict the results do not give fails", () => {
		const candidate = mutate((copy) => {
			copy.verdict = "can";
		});
		expect(problems(candidate)).toContain(
			"verdict: differs from the results, which give can-partly",
		);
	});

	test("the verdict rule follows the results", () => {
		const worked = record.capabilities.map((cap) => ({
			...cap,
			result: "worked" as const,
		}));
		expect(derivedVerdict(worked)).toBe("can");
		const noShell = worked.map((cap) =>
			cap.id === "shell-access" ? { ...cap, result: "failed" as const } : cap,
		);
		expect(derivedVerdict(noShell)).toBe("cannot");
		expect(derivedVerdict(record.capabilities)).toBe("can-partly");
	});

	test("a missing baseline item fails", () => {
		const candidate = mutate((copy) => {
			const baseline = copy.baseline as Record<string, unknown>;
			baseline["clipboard-sharing-off"] = undefined;
		});
		expect(problems(candidate)).toContain(
			"baseline.clipboard-sharing-off: missing",
		);
	});

	test("a run count that is missing fails", () => {
		const noRuns = mutate((copy) => {
			(copy as Record<string, unknown>).runs = undefined;
		});
		expect(problems(noRuns)).toContain("runs: missing field");
		const stageWithoutRuns = mutate((copy) => {
			const stages = copy.stages as Record<string, unknown>[];
			if (stages[0]) stages[0].runs = undefined;
		});
		expect(problems(stageWithoutRuns)).toContain(
			"stages: a stage needs a name, seconds and a run count",
		);
	});

	test("missing operator facts fail", () => {
		const candidate = mutate((copy) => {
			copy.operator_facts = [];
		});
		expect(problems(candidate)).toContain(
			"operator_facts: needs at least one sentence",
		);
	});

	test("a host name fails", () => {
		expect(problems(withObserved("reached studio-mini.local"))).toContain(
			`${GUEST_RECORD}: host name`,
		);
		expect(problems(withObserved("ran on fixturehost"))).toContain(
			`${GUEST_RECORD}: host name`,
		);
	});

	test("a host label that is not neutral fails", () => {
		const candidate = mutate((copy) => {
			copy.hosts = { guest_host: "office-mac", coordinator: "main-mac" };
		});
		expect(problems(candidate)).toContain(
			"hosts: a host is not a neutral label",
		);
	});

	test("an IP address fails", () => {
		expect(problems(withObserved("guest at 10.0.0.12"))).toContain(
			`${GUEST_RECORD}: IP address`,
		);
		expect(
			problems(withObserved("fd7a:115c:a1e0:ab12:4843:cd96:6258:b240")),
		).toContain(`${GUEST_RECORD}: IP address`);
	});

	test("the SSH user and the login fail", () => {
		expect(problems(withObserved("signed in as sshfixture"))).toContain(
			`${GUEST_RECORD}: forbidden name`,
		);
		expect(problems(withObserved("owner fixtureuser"))).toContain(
			`${GUEST_RECORD}: user name`,
		);
		expect(problems(withObserved("ssh someone@buildbox"))).toContain(
			`${GUEST_RECORD}: user at host`,
		);
	});

	test("a home path and a password value fail", () => {
		expect(problems(withObserved("wrote /Users/guest1/Library"))).toContain(
			`${GUEST_RECORD}: home path`,
		);
		expect(problems(withObserved("password: hunter22"))).toContain(
			`${GUEST_RECORD}: password value`,
		);
	});

	test("a non-canonical file fails", () => {
		expect(problems(JSON.stringify(record))).toContain(
			`${GUEST_RECORD}: not canonical JSON`,
		);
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

	test("setup writes auto-login and the keep-awake agent", () => {
		const script = setupScript();
		expect(script).toContain("sudo tee /etc/kcpassword");
		expect(script).toContain("autoLoginUser");
		expect(script).toContain("caffeinate</string><string>-dimsu");
		expect(kickstartScript()).toContain(
			"launchctl kickstart -k system/io.lima-vm.lima-macos-init",
		);
	});
});

describe("guest setup instance names", () => {
	test("a plain Lima name passes", () => {
		for (const name of ["yen-rebuild", "yen-rebuild-run", "a1_b2"])
			expect(validInstanceName(name)).toBe(true);
	});

	test("a name that could run as shell on the host fails", () => {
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
