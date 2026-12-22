import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const repoRoot = process.cwd();
const read = (path: string) => readFileSync(join(repoRoot, path), "utf8");

describe("documentation contracts", () => {
	test("public docs name the Hosts palette rows as the Swift source titles them", () => {
		const rowsSource = read(
			"yen-terminal/overlays/macos/Sources/Features/Command Palette/TerminalCommandPaletteHostsResults.swift",
		);
		// A row is `row("<key>", "<title>", ...)` or `statusRow("<key>", "<title>", ...)`,
		// and the palette shows it under the `Hosts: ` prefix. `\\(name)` in a title is
		// the Mac the row names, written <Mac> in the docs.
		const title = (key: string) => {
			const match = rowsSource.match(
				new RegExp(`(?:row|Row)\\(\\s*"${key}",\\s*"([^"]+)"`),
			);
			expect(match, `palette row ${key}`).not.toBeNull();
			return `Hosts: ${(match?.[1] ?? "").replace("\\(name)", "<Mac>")}`;
		};
		// JSX wraps prose at any word, so compare its text with whitespace collapsed.
		const manual = read("app/docs/docs-client.tsx")
			.replaceAll("&lt;Mac&gt;", "<Mac>")
			.replace(/\s+/g, " ");
		const llms = read("public/llms.txt");
		const security = read("_docs/04-security.md");
		const desktop = read("_docs/13-desktop-features.md");

		for (const key of [
			"first-connection",
			"key-sign-in",
			"tailscale-check",
			"refresh",
		]) {
			const name = title(key);
			const bare = name.slice("Hosts: ".length);
			expect(manual, key).toContain(bare);
			expect(llms, key).toContain(bare);
			expect(desktop, key).toContain(bare);
		}
		for (const key of ["first-connection", "key-sign-in"]) {
			expect(security, key).toContain(`\`${title(key)}\``);
		}
	});

	test("public docs name the tab session icons and the sidebar Hosts rule as the source does", () => {
		const stateSource = read(
			"yen-terminal/overlays/macos/Sources/Features/Sessions/PaneSessionState.swift",
		);
		const sidebarSource = read(
			"yen-terminal/overlays/macos/Sources/Features/TabSidebar/TabSidebarHostsSection.swift",
		);
		const live = stateSource.match(/case \.live:\s*return "([^"]+)"/)?.[1];
		const remote = stateSource.match(/"(Remote session on) \\\(names\)"/)?.[1];
		expect(live).toBeDefined();
		expect(remote).toBeDefined();
		// The section starts collapsed and discovers only while expanded and showing.
		expect(sidebarSource).toContain(
			"@Published private(set) var isExpanded = false",
		);
		expect(sidebarSource).toContain("expanded && showing");

		const manual = read("app/docs/docs-client.tsx").replace(/\s+/g, " ");
		const llms = read("public/llms.txt");
		const security = read("_docs/04-security.md");
		for (const label of [live ?? "", remote ?? ""]) {
			expect(manual, label).toContain(label);
			expect(llms, label).toContain(label);
		}
		expect(manual).toContain(
			"It starts collapsed. YEN looks for your Macs only while the section is expanded and the sidebar is on screen",
		);
		expect(llms).toContain(
			"it starts collapsed, and YEN looks for your Macs only while it is expanded and the sidebar is on screen",
		);
		expect(security).toContain("`TabSidebarHostsSection.wantsDiscovery`");
	});

	test("a remote pane that cannot attach waits for Return, as the docs say", () => {
		// Under Tailscale SSH the exit status cannot come back, so the other Mac
		// prints the reason and holds the pane. No other test sees the wait.
		expect(read("yen-cli/lib/sessions-remote.sh")).toContain(
			'press Return to close\\n" "$s" >&2; fi; read -r _; exit',
		);
		expect(read("app/docs/docs-client.tsx").replace(/\s+/g, " ")).toContain(
			"With Tailscale SSH on the other Mac, a remote pane that cannot attach shows the reason from that Mac and closes when you press Return.",
		);
	});

	test("public docs, privacy and terms carry the remote sessions contract", () => {
		const manual = read("app/docs/docs-client.tsx");
		const start = manual.indexOf('<h3 id="remote-sessions"');
		const end = manual.indexOf("</DocSection>", start);
		expect(start).toBeGreaterThanOrEqual(0);
		expect(end).toBeGreaterThan(start);
		const remote = manual.slice(start, end);
		const llms = read("public/llms.txt");
		// JSX wraps prose at any word, so compare its text with whitespace collapsed.
		const privacy = read("components/docs/legal-privacy-content.tsx").replace(
			/\s+/g,
			" ",
		);
		const terms = read("app/terms/terms-client.tsx");
		const security = read("_docs/04-security.md");

		// How to reach the other Mac, as the CLI and the palette do it.
		expect(remote).toContain("yen sessions list --host studio");
		expect(remote).toContain("yen sessions attach --host studio <id>");
		expect(remote).toContain("turn on Remote Login in System Settings &gt;");
		expect(remote).toContain("signing in must work without a password");
		expect(remote).toContain("Set Up Key Sign-In for &lt;Mac&gt;");
		expect(llms).toContain("exit codes 10-17");
		expect(remote).toContain(
			"SSH server; the open-source command-line Tailscale can.",
		);
		expect(manual).toContain('<a href="#remote-sessions"');
		expect(llms).toContain("https://yen.chat/#remote-sessions");
		expect(llms).toContain("`yen sessions attach --host <mac> <id>`");
		expect(llms).toContain("cannot be a Tailscale SSH server");
		expect(llms).toContain("nothing is sent to YEN");

		// Which Macs YEN looks at, and what closing a remote pane does to a session.
		const prose = manual.replace(/\s+/g, " ");
		expect(prose).toContain(
			"YEN lists only your own Macs that run the Tailscale app or daemon, not devices shared with you, devices whose Tailscale key expired, or Tailscale nodes that other apps embed.",
		);
		expect(llms).toContain("not a Tailscale node that another app embeds");
		expect(prose).toContain(
			"Closing a remote pane, tab, or window only detaches: YEN does not ask, and the session keeps running on the other Mac.",
		);
		expect(llms).toContain(
			"closing a remote pane, tab or window only detaches, without asking, and the session keeps running on the other Mac",
		);

		// Tailscale is the user's software and network, never a YEN provider.
		expect(privacy).toContain("not a YEN service provider");
		expect(privacy).toContain("YEN stores no passwords");
		expect(privacy).toContain("None of this is sent to YEN.");
		expect(terms).toContain("Tailscale and SSH are third-party");
		expect(security).toContain("## Remote Attach Threat Model");

		// No public claim the code and its tests cannot back.
		const llmsRemote = llms
			.split("\n")
			.filter((line) => line.includes("remote-sessions"))
			.join("\n");
		const privacyRemote = privacy.slice(
			privacy.indexOf(">Remote sessions</h3>"),
			privacy.indexOf("</div>", privacy.indexOf(">Remote sessions</h3>")),
		);
		expect(llmsRemote).not.toBe("");
		expect(privacyRemote).toContain("Tailscale");
		for (const text of [remote, llmsRemote, privacyRemote]) {
			expect(text).not.toMatch(
				/security audit|audited|end-to-end encrypt|guarantee/i,
			);
		}
	});

	test("public docs and privacy say Dictation runs only on this Mac", () => {
		const manual = read("app/docs/docs-client.tsx").replace(/\s+/g, " ");
		const privacy = read("components/docs/legal-privacy-content.tsx").replace(
			/\s+/g,
			" ",
		);
		const llms = read("public/llms.txt");
		expect(llms).toContain(
			"- Built-in speech-to-text (Option + Space) — on-device only with SpeechAnalyzer; audio never leaves the Mac; no YEN speech service",
		);
		expect(privacy).toContain("Dictation runs entirely on your Mac");
		expect(manual).toContain("Dictation runs only on this Mac");

		const retired = [
			"legacy recognizer",
			"SFSpeechRecognizer",
			"Apple's service",
			"Apple&apos;s service",
			"Apple&apos;s network service",
		];
		const pages: [string, string][] = [
			["README.md", read("README.md")],
			["public/llms.txt", llms],
			["app/docs/docs-client.tsx", manual],
			["components/docs/legal-privacy-content.tsx", privacy],
		];
		for (const [path, text] of pages) {
			for (const phrase of retired) {
				expect(text.includes(phrase), `${path} names ${phrase}`).toBe(false);
			}
		}
	});
});
