import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
	buildSwift,
	SWIFT_BUILD_LIMIT_MS,
	SwiftProgram,
} from "./fixtures/swift-program";

const marker = new SwiftProgram(
	["scripts/manual/34-key-marker.swift"],
	() => `
import Foundation
func row(_ counter: UInt8, delay: UInt16=0) -> [UInt8] {
 var bytes=[UInt8](repeating:42,count:40)
 func fill(_ color:[UInt8]) { for _ in 0..<8 { bytes += color + [255] } }
 let blue:[UInt8]=[255,0,0]
 fill(blue)
 let payload=Int(delay)*256+Int(counter)
 for bit in (0..<24).reversed() {
  fill(payload & (1<<bit) == 0 ? [0,0,255] : [0,255,0])
  fill(blue)
 }
 return bytes
}
func read(_ bytes:[UInt8])->UInt32? {
 bytes.withUnsafeBufferPointer{KeyMarker.decode($0)}
}
for delay:UInt16 in [0,8333,16667,65535] {
 for index:UInt8 in [0,1,2,127,150,255] {
  let marker=row(index,delay:delay)
  precondition(read(marker)==UInt32(delay)*256+UInt32(index))
  precondition(read(Array(marker.dropLast(32)))==nil)
  precondition(read(Array(marker.dropFirst(72)))==nil)
 }
}
precondition(read([UInt8](repeating:255,count:3200))==nil)
var run=KeySequence(delay:8333)
let base:UInt32=8333*256
precondition(!run.ready)
run.observe(base,at:100)
precondition(run.ready)
var gone=run
gone.missing()
precondition(gone.invalid && !gone.canPost(1))
precondition(run.canPost(1) && !run.canPost(2))
run.observe(base,at:101)
precondition(run.response(to:1,since:102)==nil)
run.observe(base+1,at:110)
run.observe(base+1,at:120)
precondition(run.response(to:1,since:102)==110)
precondition(!run.canPost(1) && run.canPost(2))
precondition(run.response(to:1,since:111)==nil)
run.observe(base+3,at:130)
precondition(run.invalid)
var control=KeySequence(delay:0)
control.observe(base,at:123)
precondition(control.invalid)
print("marker checks passed")
`,
	["-j1", "-swift-version", "5"],
);

test("only the expected marker in order identifies a displayed key", () => {
	expect(marker.run([]).trim()).toBe("marker checks passed");
});

test(
	"a terminal key advances the marker once and quit restores the PTY",
	() => {
		const dir = join(marker.root, "cli");
		mkdirSync(dir);
		const cli = buildSwift(
			dir,
			[
				"scripts/manual/34-measure-key-latency.swift",
				"scripts/manual/34-key-marker.swift",
			],
			{},
			["-j1", "-O", "-parse-as-library"],
		);
		const child = spawnSync(
			"/usr/bin/python3",
			[
				"-c",
				String.raw`
import os,pty,re,select,subprocess,sys,termios
master,slave=pty.openpty()
import fcntl,struct
def resize(cols, rows=24):
 fcntl.ioctl(slave,termios.TIOCSWINSZ,struct.pack("HHHH",rows,cols,0,0))
prior=termios.tcgetattr(slave)
resize(40)
narrow=subprocess.run([sys.argv[1],"target","8333","1"],stdin=slave,stdout=slave,timeout=3)
assert narrow.returncode==1
assert termios.tcgetattr(slave)==prior
assert select.select([master],[],[],3)[0]
assert b"52 columns" in os.read(master,4096)
resize(49,17)
resizing=subprocess.Popen([sys.argv[1],"target","0","2"],stdin=slave,stdout=slave)
try:
 assert not select.select([master],[],[],0.2)[0],"target rejected the provisional engine grid"
 resize(120,36)
 assert select.select([master],[],[],2)[0]
 first=b""
 while b"\x1b[0m" not in first:
  assert select.select([master],[],[],1)[0],first
  first+=os.read(master,4096)
 assert first.count(b"\x1b[48;2;")==49
 os.write(master,b"q")
 assert resizing.wait(timeout=2)==0 and termios.tcgetattr(slave)==prior
 while select.select([master],[],[],0)[0]: os.read(master,4096)
finally:
 if resizing.poll() is None: resizing.kill()
resize(80)
trial=0x800001
p=subprocess.Popen([sys.argv[1],"target","8333",str(trial)],stdin=slave,stdout=slave)
def frame(index):
 data=b""
 while b"\x1b[0m" not in data:
  assert select.select([master],[],[],3)[0],data
  data+=os.read(master,4096)
 colors=re.findall(rb"\x1b\[48;2;(\d+;\d+;\d+)m ",data)
 expected=[b"0;0;255"]
 for bit,tag in zip(f"{8333:016b}{index:08b}", f"{trial:024b}"):
  expected.extend([b"255;0;0" if bit=="0" else b"0;255;0", b"0;0;255" if tag=="0" else b"255;255;0"])
 assert colors==expected,(index,colors)
try:
 frame(0)
 for i in (1,2):
  os.write(master,b"a")
  frame(i)
 os.write(master,b"q")
 assert p.wait(timeout=3)==0
 assert prior==termios.tcgetattr(slave),(prior,termios.tcgetattr(slave))
 print("PTY restored")
finally:
 if p.poll() is None: p.kill()
`,
				cli,
			],
			{ encoding: "utf8", timeout: 15000 },
		);
		expect(child.status, child.stderr).toBe(0);
		expect(child.stdout.trim()).toBe("PTY restored");
	},
	SWIFT_BUILD_LIMIT_MS,
);

test(
	"the target requires a trial ID and withholds a response if its requested hold is interrupted",
	() => {
		const dir = join(marker.root, "hold");
		mkdirSync(dir);
		const cli = buildSwift(
			dir,
			[
				"scripts/manual/34-measure-key-latency.swift",
				"scripts/manual/34-key-marker.swift",
			],
			{
				"Stream.swift": String.raw`
import Darwin
import Foundation

// Keep the real target loop and CLI exit path, with no terminal or signal.
extension KeyMarker {
    static func isatty(_ fd: Int32) -> Int32 { 1 }
    static func tcgetattr(_ fd: Int32, _ value: inout termios) -> Int32 { 0 }
    static var changes = 0
    static func tcsetattr(_ fd: Int32, _ action: Int32, _ value: inout termios) -> Int32 {
        changes += 1
        return changes == 2 && ProcessInfo.processInfo.environment["FAIL_RESTORE"] == "1" ? -1 : 0
    }
    static func ioctl(_ fd: Int32, _ request: UInt, _ size: inout winsize) -> Int32 {
        size.ws_col = 80
        size.ws_row = 24
        return 0
    }

    static var input = "aaq".utf8.makeIterator()
    static func read(_ fd: Int32, _ byte: inout UInt8, _ count: Int) -> Int {
        guard let next = input.next() else { return 0 }
        byte = next
        return 1
    }

    static var holds = 0
    static func usleep(_ delay: useconds_t) -> Int32 {
        holds += 1
        fputs("\(delay)\n", stderr)
        if String(holds) != ProcessInfo.processInfo.environment["INTERRUPT_AT"] { return 0 }
        errno = EINTR
        return -1
    }
}
`,
			},
			["-j1", "-O", "-parse-as-library"],
		);
		for (const args of [[], ["0"], ["0042"], ["16777216"], ["1", "2"]]) {
			const rejected = spawnSync(cli, ["target", "8333", ...args], {
				encoding: "utf8",
				timeout: 5000,
			});
			expect(rejected.status).toBe(1);
			expect(rejected.stdout).toContain("trial ID");
			expect(rejected.stdout).not.toContain("\x1b");
			expect(rejected.stderr).toBe("");
		}
		const failedRestore = spawnSync(cli, ["target", "0", "42"], {
			env: { NODE_ENV: "test", FAIL_RESTORE: "1" },
			encoding: "utf8",
			timeout: 5000,
		});
		expect(failedRestore.stdout).toContain("\x1b[?25h\x1b[?1049l");
		expect(failedRestore.status).toBe(1);
		let trialID = 0;
		function produce(delay: number, interruptAt: number) {
			trialID += 1;
			const result = spawnSync(
				cli,
				["target", String(delay), String(trialID)],
				{
					encoding: "utf8",
					env: { NODE_ENV: "test", INTERRUPT_AT: String(interruptAt) },
					timeout: 5000,
				},
			);
			expect(result.stdout).toContain("\x1b[?25h\x1b[?1049l");
			const bodies = result.stdout.split("\x1b[6;4H").slice(1);
			const bits = trialID.toString(2).padStart(24, "0");
			for (const [index, body] of bodies.entries()) {
				let expected = "\x1b[48;2;0;0;255m ";
				const payload = (delay * 256 + index).toString(2).padStart(24, "0");
				for (let i = 0; i < 24; i++) {
					expected +=
						payload[i] === "0" ? "\x1b[48;2;255;0;0m " : "\x1b[48;2;0;255;0m ";
					expected +=
						bits[i] === "0" ? "\x1b[48;2;0;0;255m " : "\x1b[48;2;255;255;0m ";
				}
				expect(body.split("\x1b[0m")[0]).toBe(expected);
			}
			return {
				exit: result.status,
				frames: bodies.length,
				holds: result.stderr,
			};
		}
		expect(produce(0, 1)).toEqual({ exit: 0, frames: 3, holds: "" });
		expect(produce(8333, 0)).toEqual({
			exit: 0,
			frames: 3,
			holds: "8333\n8333\n",
		});
		expect([
			produce(16667, 1),
			produce(1, 2),
			produce(16667, 2),
			produce(65535, 2),
		]).toEqual([
			{ exit: 1, frames: 1, holds: "16667\n" },
			{ exit: 1, frames: 2, holds: "1\n1\n" },
			{ exit: 1, frames: 2, holds: "16667\n16667\n" },
			{ exit: 1, frames: 2, holds: "65535\n65535\n" },
		]);
	},
	SWIFT_BUILD_LIMIT_MS,
);
