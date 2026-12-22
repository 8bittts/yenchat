import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// A link in terminal output opens a local file only when that cannot run code.
// macOS follows some files to another target when it opens them: a Finder alias
// and an internet location file, such as `.fileloc`. Others install or run what
// they hold. YEN must refuse them, as it refuses the script they point to.
// The driver compiles the app's own policy and asks it about real files.

const POLICY = join(
	process.cwd(),
	"yen-app/inherited/macos/Sources/Helpers/UntrustedURL.swift",
);

const DRIVER = `
import Foundation

@main
struct Driver {
    static func main() throws {
        let root = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
        let files = FileManager.default
        func report(_ name: String, _ url: URL) {
            switch UntrustedURL(url.absoluteString).decision {
            case .allow: print(name, "allow")
            case .confirm: print(name, "confirm")
            case .deny(let reason): print(name, "deny", reason)
            }
        }
        func write(_ name: String) throws -> URL {
            let url = root.appendingPathComponent(name)
            try "text".write(to: url, atomically: true, encoding: .utf8)
            return url
        }
        func alias(_ name: String, to target: URL) throws -> URL {
            let url = root.appendingPathComponent(name)
            let data = try target.bookmarkData(options: .suitableForBookmarkFile)
            try URL.writeBookmarkData(data, to: url)
            return url
        }
        let script = try write("payload.command")
        let app = root.appendingPathComponent("Payload.app", isDirectory: true)
        try files.createDirectory(at: app, withIntermediateDirectories: true)
        report("alias-to-script", try alias("Report", to: script))
        report("alias-to-app", try alias("Notes", to: app))
        for name in CommandLine.arguments.dropFirst(2) { report(name, try write(name)) }
        for name in ["report.txt", "report.pdf", "photo.png", "archive.zip"] { report(name, try write(name)) }
        let folder = root.appendingPathComponent("folder", isDirectory: true)
        try files.createDirectory(at: folder, withIntermediateDirectories: true)
        report("folder", folder)
    }
}
`;

const REFUSED = [
	// Location files: opening one opens the target it names.
	"a.fileloc",
	"a.FILELOC",
	"a.ftploc",
	"a.afploc",
	"a.vncloc",
	"a.mailloc",
	"a.newsloc",
	"a.atloc",
	// Files whose handler installs or runs what they hold.
	"a.prefPane",
	"a.saver",
	"a.scptd",
	"a.osax",
	"a.service",
	"a.jnlp",
	"a.configprofile",
	"a.definition",
	"a.shortcut",
	"a.wflow",
];

test("a link never opens a file that leads to code", () => {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "yen-untrusted-link-")));
	try {
		const driver = join(root, "driver.swift");
		const binary = join(root, "driver");
		writeFileSync(driver, DRIVER);
		const built = spawnSync(
			"/usr/bin/xcrun",
			["swiftc", "-parse-as-library", "-o", binary, POLICY, driver],
			{ encoding: "utf8" },
		);
		expect(built.status, built.stderr).toBe(0);
		const ran = spawnSync(binary, [root, ...REFUSED], { encoding: "utf8" });
		expect(ran.status, ran.stderr).toBe(0);
		expect(ran.stdout.trim().split("\n")).toEqual([
			"alias-to-script deny unsafeFile",
			"alias-to-app deny unsafeFile",
			...REFUSED.map((name) => `${name} deny unsafeFile`),
			"report.txt allow",
			"report.pdf allow",
			"photo.png allow",
			"archive.zip allow",
			"folder allow",
		]);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}, 300_000);
