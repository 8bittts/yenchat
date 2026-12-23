import { test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildHistoryDecoder } from "../scripts/rebuild/lib/history-decoder";

const source = "yen-terminal/overlays/macos/Sources/Features/TokenUsage";
function line(n: number, timestamp = "2026-01-14T12:00:00Z") {
	const counts = { input_tokens: n };
	return `${JSON.stringify({
		timestamp,
		type: "event_msg",
		payload: {
			type: "token_count",
			info: { last_token_usage: counts, total_token_usage: counts },
		},
	})}\n`;
}
const frame = (text: string) =>
	Buffer.from(Bun.zstdCompressSync(Buffer.from(text)));
function run(command: string, args: string[]) {
	const p = spawnSync(command, args, {
		stdio: "inherit",
		timeout: 180000,
		env: { ...process.env, TZ: "UTC" },
	});
	if (p.status !== 0)
		throw p.error ?? new Error(`${command} failed ${p.status} ${p.signal}`);
}
test("Codex history counts compressed rollouts of the days it has not saved", () => {
	const root = mkdtempSync(join(tmpdir(), "yen-zstd-test-"));
	const bin = join(root, "bin");
	const runner = join(root, "history");
	try {
		const helper = buildHistoryDecoder(root);
		mkdirSync(bin);
		copyFileSync(helper, join(bin, "yen-zstd"));
		const prefix = frame(line(31));
		const fixtures = {
			plain: line(17),
			local: line(17) + line(31),
			early: line(53, "2026-01-14T23:59:00Z"),
			late: line(53, "2026-01-15T00:01:00Z") + line(61, "2026-01-15T00:05:00Z"),
			midnight: frame(
				line(53, "2026-01-14T23:59:00Z") +
					line(53, "2026-01-15T00:01:00Z") +
					line(61, "2026-01-15T00:05:00Z"),
			),
			valid: frame(
				line(17) + line(23) + line(23) + line(97, "2026-01-15T01:00:00Z"),
			),
			truncated: Buffer.concat([prefix, frame(line(73)).subarray(0, -2)]),
			junk: Buffer.concat([prefix, Buffer.from("junk")]),
			window: Buffer.concat([prefix, Buffer.from("28b52ffd0070010000", "hex")]),
			malformed: frame(`${line(31)}{bad "token_count"}\n`),
			partial: frame(`${line(31)}{`),
			// A line over the limit is passed over, and a line can start in one frame and end in the next.
			long: Buffer.concat([
				prefix,
				...Array(40).fill(frame(" ".repeat(1 << 20))),
				frame(`${line(73)}${line(91).slice(0, 8)}`),
				frame(line(91).slice(8)),
			]),
		};
		for (const [name, data] of Object.entries({
			...fixtures,
			earlyArchive: frame(fixtures.early),
			twoEarly: frame(
				line(53, "2026-01-14T09:00:00Z") + line(57, "2026-01-14T11:00:00Z"),
			),
			noon: line(53),
			nine: line(53, "2026-01-14T09:00:00Z"),
			noonArchive: frame(line(53)),
			oneFile: frame(
				fixtures.early + line(57, "2026-01-14T23:59:30Z") + fixtures.late,
			),
			damagedEarly: Buffer.concat([frame(fixtures.early), Buffer.from("junk")]),
			lateArchive: frame(fixtures.late),
		}))
			writeFileSync(join(root, name), data);
		run("/usr/bin/swiftc", [
			"-module-cache-path",
			join(root, "modules"),
			"-parse-as-library",
			"-o",
			runner,
			...[
				"TokenUsageIndex",
				"TokenRecord",
				"TokenCodex",
				"TokenOpenCode",
				"TokenPlanMeter",
				"UsageSQLite",
			].map((name) => join(source, `${name}.swift`)),
			"tests/728-codex-history.swift",
		]);
		run(runner, [root]);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}, 480000);
