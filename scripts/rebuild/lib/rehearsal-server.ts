// The staging update server of the update rehearsal (`_docs/16-rebuild.md` →
// Update rehearsal). It runs inside the guest clone, where `yen.chat` resolves
// to the clone itself, and imports nothing of the repository, because the
// harness pushes this one file beside a `bun`.
//
//   bun rehearsal-server.ts <folder> <port>
//
// The folder holds `cert.pem`, `key.pem`, `feeds/<mode>.xml`, `files/<name>`
// and `mode`, one word that the harness changes between cases. `short` sends
// half of an archive as if it were the whole of it, and `cut` promises the
// whole and drops the connection at half. Each answered request is one line of
// `requests.txt`: mode, name, status, bytes sent, bytes in the file, and
// whether Sparkle asked.

import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import { join } from "node:path";

const FEED_PATH = "/stable/appcast.xml";
const FILE_PATH = /^\/rehearsal\/([A-Za-z0-9][A-Za-z0-9.-]*)$/;

function read(path: string): Buffer | null {
	try {
		return readFileSync(path);
	} catch {
		return null;
	}
}

/** What the server answers to one request in the present mode. */
function answer(folder: string, url: string) {
	const mode = readFileSync(join(folder, "mode"), "utf8").trim();
	const path = url.split("?")[0] ?? "";
	if (path === FEED_PATH) {
		const body = read(join(folder, "feeds", `${mode}.xml`));
		return { mode, name: "feed", body, part: body, cut: false };
	}
	const name = FILE_PATH.exec(path)?.[1];
	if (!name)
		return { mode, name: "unknown", body: null, part: null, cut: false };
	const body = read(join(folder, "files", name));
	const broken = mode === "short" || mode === "cut";
	const part = body && broken ? body.subarray(0, body.length >> 1) : body;
	return { mode, name, body, part, cut: mode === "cut" };
}

/** Serve `folder` over TLS on `port`; port 0 takes a free one. */
export function serve(folder: string, port: number) {
	const server = createServer(
		{
			cert: readFileSync(join(folder, "cert.pem")),
			key: readFileSync(join(folder, "key.pem")),
		},
		(req, res) => {
			const { mode, name, body, part, cut } = answer(folder, req.url ?? "");
			const agent = String(req.headers["user-agent"]);
			const asker = agent.includes("Sparkle/") ? "sparkle" : "other";
			const log = (status: number, sent: number, size: number) =>
				appendFileSync(
					join(folder, "requests.txt"),
					`${mode} ${name} ${status} ${sent} ${size} ${asker}\n`,
				);
			if (!body || !part) {
				res.writeHead(404).end();
				log(404, 0, 0);
				return;
			}
			res.writeHead(200, {
				"Content-Length": cut ? body.length : part.length,
				"Content-Type":
					name === "feed" ? "application/xml" : "application/octet-stream",
			});
			const sent = () => log(200, part.length, body.length);
			if (!cut) {
				res.end(part, sent);
				return;
			}
			res.write(part, () => {
				sent();
				setTimeout(() => req.socket.destroy(), 200);
			});
		},
	);
	server.listen(port);
	return server;
}

if (import.meta.main) {
	const [folder = "", port = ""] = process.argv.slice(2);
	serve(folder, Number(port)).on("listening", () =>
		writeFileSync(join(folder, "server.pid"), `${process.pid}\n`),
	);
}
