import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("publication requires the served bytes and permanent app redirects", () => {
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
		const redirects = [
			["/docs/config", "https://yen.chat/#guide"],
			["/docs/config/reference", "https://yen.chat/#guide"],
			["/docs/install/release-notes/1-0-313", "https://blog.yen.chat/releases"],
		] as const;
		write(
			"responses.ts",
			`
const publication = process.env.YEN_VERIFY_PUBLISHED_ROWS === "1";
const version = ${JSON.stringify(version)};
if (!publication) {
	version.version = "1.313";
	version.url = "https://github.com/8bittts/yenchat/releases/download/v1.313/yen-1313.dmg";
}
const redirects = new Map(${JSON.stringify(redirects)});
const fault = process.env.FAULT;
globalThis.fetch = async (input, init) => {
	const url = new URL(input);
	const path = url.pathname;
	const target = redirects.get(path);
	if (target) {
		if (!publication || init?.redirect !== "manual" || url.href !== "https://yen.chat" + path)
			throw new Error("unexpected app link request");
		return Response.redirect(fault === "target:" + path ? "https://yen.chat/" : target,
			fault === "status:" + path ? 302 : 308);
	}
	const status = fault === path ? 503 : 200;
	if (path === "/stable/version.json") return Response.json(version, {status});
	if (path === "/stable/appcast.xml") return new Response(\`<enclosure url="\${version.url}" length="1000001"/>\`, {status});
	if (path === "/download") return Response.redirect(version.url,302);
	if (String(input) !== version.url) throw new Error("unexpected URL");
	if (init?.method !== (publication ? "GET" : "HEAD")) throw new Error("wrong DMG method");
	const bytes = new Uint8Array(1000001);
	if (fault === "bytes") bytes[bytes.length-1] = 1;
	return new Response(init?.method === "HEAD" ? null : bytes, {status,headers:{"content-length": String(bytes.length)}});
};
`,
		);
		const check = (fault: string, publish = true) => {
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
						YEN_VERIFY_PUBLISHED_ROWS: publish ? "1" : "0",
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
		expect(check("", false)).toEqual({ exit: 0, receipt: false });
		expect(check("")).toEqual({ exit: 0, receipt: true });
		const faults = [
			"bytes",
			"/stable/version.json",
			"/stable/appcast.xml",
			...redirects.flatMap(([path]) => [`status:${path}`, `target:${path}`]),
		];
		for (const fault of faults)
			expect(check(fault), fault).toEqual({ exit: 1, receipt: false });
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}, 30000);
