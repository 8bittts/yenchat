// A stand-in for the user's other Mac (`_docs/16-rebuild.md` → Person checks):
// a private sshd on 127.0.0.1 with its own keys and known hosts, and a
// Tailscale command that counts its runs and names Macs of a test network.
// All of it lies in the fixture home; the sshd reads and writes nothing in
// `~/.ssh`, and the groups end each process that starts here.
// `scripts/manual/35-verify-remote-attach-loopback.sh` is a like setup for the
// command line.

import { randomUUID } from "node:crypto";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { mustRun, run } from "./host";
import { waitFor } from "./interrupt";
import { type Copy, endOwn, stillRuns } from "./person-copy";
import { type ProcInfo, procInfo, userProcesses } from "./run-guard-proc";

/** Addresses of a network that never exists (RFC 5737); ssh maps the first to 127.0.0.1. */
export const MACS = {
	loop: ["Loop Mac", "192.0.2.10"],
	trust: ["Trust Mac", "192.0.2.11"],
	key: ["Key Mac", "192.0.2.12"],
	approve: ["Approve Mac", "192.0.2.13"],
	broken: ["Broken Mac", "192.0.2.14"],
} as const;
export type MacName = keyof typeof MACS;

const freePort = (): Promise<number> =>
	new Promise((resolve, reject) => {
		const server = createServer();
		server.on("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const address = server.address();
			server.close(() =>
				typeof address === "object" && address
					? resolve(address.port)
					: reject(new Error("no free port")),
			);
		});
	});

function script(path: string, text: string): string {
	writeFileSync(path, `#!/bin/bash\n${text}\n`);
	chmodSync(path, 0o755);
	return path;
}

/** The status that the stand-in for Tailscale prints. */
export function tailscaleStatus(macs: readonly (readonly [string, string])[]) {
	const peers = macs.map(([name, address], i) => [
		`node${i}`,
		{
			ID: `n${i}`,
			HostName: name,
			DNSName: "",
			OS: "macOS",
			UserID: 1,
			TailscaleIPs: [address],
			Online: true,
			PeerAPIURL: [`http://${address}:1`],
		},
	]);
	return {
		BackendState: "Running",
		Self: { ID: "self", UserID: 1 },
		Peer: Object.fromEntries(peers),
	};
}

export class Peer {
	readonly dir: string;
	readonly session = randomUUID().toUpperCase();
	private port = 0;
	private sshd: ProcInfo | null = null;

	constructor(private readonly copy: Copy) {
		this.dir = join(copy.home, "p");
	}

	private at(...path: string[]): string {
		return join(this.dir, ...path);
	}

	/** Make the keys, the other Mac's home and app, the ssh wrapper and the Tailscale stand-in. */
	async make(...macs: MacName[]): Promise<void> {
		const bin = "Applications/YEN.app/Contents/Resources/bin";
		mkdirSync(this.at(bin), { recursive: true });
		mkdirSync(this.at(".local/state/yen/zmx"), {
			recursive: true,
			mode: 0o700,
		});
		for (const key of ["host_key", "client_key", "other_key"])
			mustRun("/usr/bin/ssh-keygen", [
				"-q",
				"-t",
				"ed25519",
				"-N",
				"",
				"-C",
				"test",
				"-f",
				this.at(key),
			]);
		this.port = await freePort();
		const publicKey = (name: string) =>
			readFileSync(this.at(`${name}.pub`), "utf8").trim();
		writeFileSync(this.at("authorized_keys"), `${publicKey("client_key")}\n`);
		writeFileSync(
			this.at("sshd_config"),
			`Port ${this.port}
ListenAddress 127.0.0.1
HostKey ${this.at("host_key")}
AuthorizedKeysFile ${this.at("authorized_keys")}
PidFile none
UsePAM no
StrictModes no
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitUserRC no
SetEnv HOME=${this.dir}
`,
		);
		writeFileSync(
			this.at("known_hosts"),
			`[127.0.0.1]:${this.port} ${publicKey("host_key")}\n`,
		);
		writeFileSync(this.at("known_none"), "");
		const host = (
			mac: MacName,
			key: string,
			known: string,
		) => `Host ${MACS[mac][1]}
  HostName 127.0.0.1
  Port ${this.port}
  IdentityFile ${this.at(key)}
  IdentitiesOnly yes
  UserKnownHostsFile ${this.at(known)}
  GlobalKnownHostsFile /dev/null
`;
		writeFileSync(
			this.at("ssh_config"),
			[
				host("loop", "client_key", "known_hosts"),
				host("trust", "client_key", "known_none"),
				host("key", "other_key", "known_hosts"),
			].join(""),
		);
		// 2 Macs that no sshd can play: one waits for an approval, one fails.
		script(
			this.at("ssh"),
			`case " $* " in
*" ${MACS.approve[1]} "*) echo "# Tailscale SSH requires an additional check." >&2; exit 255 ;;
*" ${MACS.broken[1]} "*) echo "broken" >&2; exit 1 ;;
esac
exec /usr/bin/ssh -F ${this.at("ssh_config")} "$@"`,
		);
		// A wrapper, not a link: the CLI finds its library beside its real path.
		// It names its home itself, so no login can show it the operator's sessions.
		script(
			this.at(bin, "yen"),
			`export HOME=${this.dir}\nexec ${join(this.copy.bundle, "Contents/Resources/bin/yen")} "$@"`,
		);
		writeFileSync(this.at("runs"), "");
		writeFileSync(
			this.at("status.json"),
			JSON.stringify(tailscaleStatus(macs.map((m) => MACS[m]))),
		);
		script(
			this.at("tailscale"),
			`echo "$PPID" >> ${this.at("runs")}\nexec /bin/cat ${this.at("status.json")}`,
		);
	}

	/** What a launch of the copy needs to reach this stand-in and nothing else. */
	launchEnv(): Record<string, string> {
		return {
			YEN_TAILSCALE_BIN: this.at("tailscale"),
			YEN_SSH_BIN: this.at("ssh"),
			YEN_REMOTE_APP: this.at("Applications/YEN.app"),
			YEN_SSH_RETRY_MAX_DELAY: "2",
		};
	}

	/** The process that started each run of the Tailscale stand-in. */
	runs(): number[] {
		return readFileSync(this.at("runs"), "utf8")
			.split("\n")
			.filter(Boolean)
			.map(Number);
	}

	async up(): Promise<void> {
		const child = Bun.spawn(
			[
				"/usr/sbin/sshd",
				"-D",
				"-f",
				this.at("sshd_config"),
				"-E",
				this.at("log"),
			],
			{ stdin: "ignore", stdout: "ignore", stderr: "ignore" },
		);
		this.sshd = procInfo(child.pid);
		this.copy.keep(child.pid);
		const answers = () =>
			run("/usr/bin/nc", ["-z", "127.0.0.1", String(this.port)]).status === 0;
		if (!(await waitFor(answers, 5000, 150)))
			throw new Error("the private sshd did not start");
	}

	/** Stop the sshd and each connection it holds. */
	down(): void {
		const { sshd } = this;
		if (!sshd) return;
		this.sshd = null;
		// The children of its pid are its own only while it runs.
		if (!stillRuns(sshd)) throw new Error("the private sshd ended by itself");
		const table = userProcesses();
		const links = table.filter((p) => p.ppid === sshd.pid);
		// The session of the other Mac goes on: only sshd's own processes end.
		const own = table.filter(
			(p) =>
				p.executable?.includes("sshd") && links.some((l) => l.pid === p.ppid),
		);
		if (endOwn([sshd, ...links, ...own], 5000).length > 0)
			throw new Error("the private sshd did not stop");
	}

	private env(): NodeJS.ProcessEnv {
		return {
			NODE_ENV: "production",
			PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
			HOME: this.dir,
			ZMX_DIR: this.at(".local/state/yen/zmx"),
		};
	}

	/** Start one session on the other Mac that writes down what it is typed. */
	async start(): Promise<void> {
		const zmx = join(this.copy.bundle, "Contents/Resources/bin/zmx");
		const typed = this.at("typed");
		writeFileSync(typed, "");
		const started = run(
			zmx,
			[
				"run",
				this.session,
				"-d",
				"/bin/bash",
				"--norc",
				"-c",
				`cat > ${typed}`,
			],
			{ cwd: this.dir, env: this.env() },
		);
		if (started.status !== 0)
			throw new Error(`the peer's session did not start: ${started.stderr}`);
		const socket = this.at(".local/state/yen/zmx", this.session);
		if (!(await waitFor(() => existsSync(socket), 5000)))
			throw new Error("the peer's session has no socket");
		for (const p of userProcesses())
			if (this.owns(p.pid)) this.copy.keep(p.pid);
	}

	/** Whether a process serves the peer's session: its command names the session. */
	private owns(pid: number): boolean {
		return run("/bin/ps", [
			"-ww",
			"-o",
			"command=",
			"-p",
			String(pid),
		]).stdout.includes(this.session);
	}

	typed(): string {
		return readFileSync(this.at("typed"), "utf8");
	}

	/** What the other Mac's own CLI says of the session: attached, detached or gone. */
	state(): string {
		const listed = run(
			this.at("Applications/YEN.app/Contents/Resources/bin/yen"),
			["sessions", "list", "--porcelain"],
			{ cwd: this.dir, env: this.env() },
		).stdout;
		const row = listed.split("\n").find((l) => l.startsWith(this.session));
		return row?.split("\t")[1] ?? "gone";
	}
}
