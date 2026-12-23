import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("publication checks the served bytes and refuses error responses with valid bodies", () => {
	const dir = mkdtempSync(join(tmpdir(), "yen-live-download-"));
	try {
		for (const folder of ["scripts", "rebuild", "public/stable"])
			mkdirSync(join(dir, folder), { recursive: true });
		const version = {
			version: "2.000",
			url: "https://github.com/8bittts/yenchat/releases/download/v2.000/yen-2000.dmg",
			sha256: new Bun.CryptoHasher("sha256")
				.update(new Uint8Array(1000001))
				.digest("hex"),
		};
		const feed = `<enclosure url="${version.url}" length="1000001"/>`;
		const write = (file: string, data: string) =>
			writeFileSync(join(dir, file), data);
		write("public/stable/version.json", JSON.stringify(version));
		write("public/stable/appcast.xml", feed);
		write(
			"rebuild/release-gates.json",
			JSON.stringify({
				version: version.version,
				image_sha256: version.sha256,
			}),
		);
		write(
			"scripts/06-verify-download-links.sh",
			"echo 'RECEIPT gate=06-verify-download-links ran=2 skipped=0 declared=2 result=PASS'",
		);
		write(
			"responses.ts",
			`
const version = ${JSON.stringify(version)};
const fault = process.env.FAULT;
globalThis.fetch = async (input, init) => {
	const path = new URL(input).pathname;
	const status = fault === path ? 503 : 200;
	if (path === "/stable/version.json") return Response.json(version, {status});
	if (path === "/stable/appcast.xml") return new Response(${JSON.stringify(feed)}, {status});
	if (path === "/download") return Response.redirect(version.url,302);
	if (String(input) !== version.url) throw new Error("unexpected URL");
	const bytes = new Uint8Array(1000001);
	if (fault === "bytes") bytes[bytes.length-1] = 1;
	return new Response(init?.method === "HEAD" ? null : bytes, {status,headers:{"content-length": String(bytes.length)}});
};
`,
		);
		const check = (fault: string) => {
			const result = Bun.spawnSync(
				[
					process.execPath,
					"test",
					"--preload",
					"./responses.ts",
					join(import.meta.dir, "10-production.prod.ts"),
					"-t",
					"GitHub serves all of it",
				],
				{
					cwd: dir,
					env: {
						...process.env,
						FAULT: fault,
						YEN_VERIFY_PUBLISHED_ROWS: "1",
						YEN_PROD_TEST_URL: "https://yen.chat",
					},
				},
			);
			const log = result.stdout.toString() + result.stderr.toString();
			expect(log).toContain("Ran 1 test across 1 file");
			return {
				exit: result.exitCode,
				receipt: log.includes("RAN|published-rows|"),
			};
		};
		expect(check("")).toEqual({ exit: 0, receipt: true });
		const faults = ["bytes", "/stable/version.json", "/stable/appcast.xml"];
		expect(faults.map(check)).toEqual(
			faults.map(() => ({ exit: 1, receipt: false })),
		);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}, 30000);
