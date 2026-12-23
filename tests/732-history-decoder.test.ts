import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildHistoryDecoder } from "../scripts/rebuild/lib/history-decoder";

test("the release decoder rejects a partial final frame after complete records", () => {
	const work = mkdtempSync(join(tmpdir(), "yen-decoder-"));
	try {
		const decoder = buildHistoryDecoder(work);
		const decode = (input: Buffer) =>
			spawnSync(decoder, [], { input, timeout: 10000 });
		const line = Buffer.from('{"count":12}\n');
		const frame = Buffer.from(Bun.zstdCompressSync(line));
		const good = decode(Buffer.concat([frame, frame]));
		expect(good.status).toBe(0);
		expect(good.stdout).toEqual(Buffer.concat([line, line]));
		for (let end = 1; end < frame.length; end++) {
			expect(
				decode(Buffer.concat([frame, frame.subarray(0, end)])).status,
			).toBe(1);
		}
		expect(decode(Buffer.from("not a frame")).status).toBe(1);
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}, 180000);
