// Samples which app is frontmost while a runtime capture runs, so the record
// can say how long the verify copy held the front. Run as
// `bun front-sampler.ts <out> <bundle id>`: every 250 ms it appends
// `<epoch ms> <1 when the bundle id is frontmost, else 0>`. It reads
// LaunchServices only and sends no event.

import { spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";

/** Milliseconds in front: each interval whose starting sample is 1. */
export function frontMsTotal(text: string): number {
	const samples = text
		.split("\n")
		.map((line) => /^(\d+) ([01])$/.exec(line.trim()))
		.filter((m): m is RegExpExecArray => m !== null)
		.map((m) => ({ at: Number(m[1]), front: m[2] === "1" }));
	let total = 0;
	for (let i = 0; i + 1 < samples.length; i++) {
		const [a, b] = [samples[i], samples[i + 1]];
		if (a?.front && b) total += b.at - a.at;
	}
	return total;
}

/** A YEN bundle identifier as is; any other app as `other`, never by name. */
export function publicFrontApp(id: string): string {
	return /^com\.yenchat\.[a-z.]+$/.test(id) ? id : "other";
}

function frontBundleId(): string {
	const front = spawnSync("lsappinfo", ["front"], { encoding: "utf8" });
	const asn = front.stdout?.trim() ?? "";
	if (!asn) return "";
	const info = spawnSync("lsappinfo", ["info", "-only", "bundleid", asn], {
		encoding: "utf8",
	}).stdout;
	return (
		/"CFBundleIdentifier"="([^"]*)"/.exec(info ?? "")?.[1] ??
		/bundleid="?([^"\s]*)/i.exec(info ?? "")?.[1] ??
		""
	);
}

if (import.meta.main) {
	const [out, bundleId] = process.argv.slice(2);
	if (!out || !bundleId)
		throw new Error("usage: front-sampler.ts <out> <bundle id>");
	for (;;) {
		appendFileSync(
			out,
			`${Date.now()} ${frontBundleId() === bundleId ? 1 : 0}\n`,
		);
		Bun.sleepSync(250);
	}
}
