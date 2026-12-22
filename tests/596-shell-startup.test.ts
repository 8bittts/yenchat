// The shell startup runner times a real first prompt, with the app's shell
// integration and without it. It must see a slow integration script, and give
// no number when the integration did not load or the shell showed no prompt.

import { afterAll, describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { integrationOf, timeShell } from "../scripts/rebuild/84-shell-startup";

const scratch = mkdtempSync(join(tmpdir(), "yen-596-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** An app whose integration runs `body` in each shell, as the engine's loader would. */
function app(name: string, body: string): string {
	const root = join(scratch, `${name}.app`);
	const scripts = join(root, "Contents/Resources/yen/shell-integration");
	for (const shell of ["zsh", "bash"])
		mkdirSync(join(scripts, shell), { recursive: true });
	writeFileSync(
		join(scripts, "zsh/.zshenv"),
		`export ZDOTDIR="$YEN_ZSH_ZDOTDIR"\n${body}\n`,
	);
	writeFileSync(join(scripts, "bash/yen.bash"), `${body}\n`);
	return root;
}

const LOADED = "_yen_bundled() { :; }";
const work = () => mkdtempSync(join(scratch, "work-"));

describe("the time to a shell's first prompt", () => {
	for (const shell of ["zsh", "bash"] as const) {
		test(`${shell} waits for the integration, and a plain one does not run it`, async () => {
			const marker = join(scratch, `ran-${shell}`);
			const slow = integrationOf(
				app(`slow-${shell}`, `${LOADED}\n: > ${marker}\n/bin/sleep 0.4`),
			);
			const dir = work();
			const plain = await timeShell(dir, shell, null);
			expect(plain.ms).toBeGreaterThan(0);
			expect(existsSync(marker)).toBe(false);
			const added = await timeShell(dir, shell, slow);
			expect(existsSync(marker)).toBe(true);
			expect(added.ms).toBeGreaterThanOrEqual(400);
			expect(added.cores).toBeGreaterThan(0);
			expect(readdirSync(dir)).toEqual([]);
		}, 30_000);

		test(`${shell} gives no number when the integration did not load`, async () => {
			const silent = integrationOf(app(`silent-${shell}`, ":"));
			await expect(timeShell(work(), shell, silent)).rejects.toThrow(
				"without an integration",
			);
		}, 30_000);

		test(`${shell} gives no number when it shows no prompt`, async () => {
			const broken = integrationOf(app(`broken-${shell}`, "exit 3"));
			await expect(timeShell(work(), shell, broken)).rejects.toThrow(
				"reached no prompt",
			);
		}, 30_000);
	}

	test("an app with no shell integration is refused", () => {
		mkdirSync(join(scratch, "Bare.app/Contents/Resources"), {
			recursive: true,
		});
		expect(() => integrationOf(join(scratch, "Bare.app"))).toThrow(
			"no shell integration",
		);
	});
});
