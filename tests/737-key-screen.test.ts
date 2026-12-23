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
			["-O", "-parse-as-library"],
		);
		const child = spawnSync(
			"/usr/bin/python3",
			[
				"-c",
				String.raw`
import os,pty,re,select,subprocess,sys,termios
master,slave=pty.openpty()
import fcntl,struct
def resize(cols):
 fcntl.ioctl(slave,termios.TIOCSWINSZ,struct.pack("HHHH",24,cols,0,0))
prior=termios.tcgetattr(slave)
resize(40)
narrow=subprocess.run([sys.argv[1],"target","8333"],stdin=slave,stdout=slave,timeout=3)
assert narrow.returncode==1
assert termios.tcgetattr(slave)==prior
assert select.select([master],[],[],3)[0]
assert b"52 columns" in os.read(master,4096)
resize(80)
p=subprocess.Popen([sys.argv[1],"target","8333"],stdin=slave,stdout=slave)
def frame(index):
 data=b""
 while b"\x1b[0m" not in data:
  assert select.select([master],[],[],3)[0],data
  data+=os.read(master,4096)
 colors=re.findall(rb"\x1b\[48;2;(\d+;\d+;\d+)m ",data)
 expected=[b"0;0;255"]
 for bit in f"{8333:016b}{index:08b}":
  expected.extend([b"255;0;0" if bit=="0" else b"0;255;0", b"0;0;255"])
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
