import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { swiftBlock } from "./fixtures/swift-block";
import { SwiftProgram } from "./fixtures/swift-program";

const adapter = new SwiftProgram([], () => {
	const source = readFileSync(
		"yen-app/inherited/macos/Sources/YEN/Ghostty.Surface.swift",
		"utf8",
	);
	const members = [
		"func resize(width: UInt32, height: UInt32) -> TerminalGridSize",
		"func setPreedit(_ text: String?)",
		"private func withSelection<T>(_ read: (yen_text_s) -> T) -> T?",
		"var selectedRange: NSRange?",
		"var selectionOrigin: CGPoint?",
		"var selectedText: String?",
	].map((head) => `${head} ${swiftBlock(source, head)}`);
	return `
import Foundation
struct TerminalGridSize { let columns, rows:UInt16 }
struct Pane {
    let surface = 5
    ${members.join("\n")}
}
struct yen_text_s {
    var text:UnsafePointer<CChar>!
    var offset_start:UInt32 = 12
    var offset_len:UInt32 = 3
    var tl_px_x:Double = 14
    var tl_px_y:Double = 23
}
var selection: String?
var outstanding = 0
func yen_surface_read_selection(_ pane:Int, _ text:inout yen_text_s) -> Bool {
    guard let selection else { return false }
    text.text = UnsafePointer(strdup(selection))
    outstanding += 1
    return true
}
func yen_surface_free_text(_ pane:Int, _ text:inout yen_text_s) {
    free(UnsafeMutablePointer(mutating:text.text))
    outstanding -= 1
}
func yen_surface_set_size(_ pane:Int,_ w:UInt32,_ h:UInt32){ print("size",pane,w,h) }
func yen_surface_size(_ pane:Int) -> TerminalGridSize {
    print("read",pane)
    return .init(columns:98,rows:21)
}
func yen_surface_preedit(_ pane:Int,_ text:UnsafePointer<CChar>?,_ count:UInt) {
    print(pane,text.map {String(cString:$0)} ?? "clear",count)
}
let pane=Pane()
if CommandLine.arguments.count == 1 {
    let size = pane.resize(width:784,height:336)
    print(size.columns,size.rows)
    pane.setPreedit("台a")
    pane.setPreedit(nil)
} else {
    print(pane.selectedText == nil,pane.selectionOrigin == nil,pane.selectedRange == nil,outstanding)
    selection = "台"
    let r=pane.selectedRange!
    let point=pane.selectionOrigin!
    print(pane.selectedText!,r.location,r.length,point.x,point.y,outstanding)
    selection = ""
    print(pane.selectedText == "",outstanding)
}
`;
});
test("resizing reads the resulting grid and marked text uses UTF-8 bytes with an explicit clear", () => {
	expect(adapter.run([]).trim()).toBe(`size 5 784 336
read 5
98 21
5 台a 4
5 clear 0`);
});
test("selection reads preserve empty text, missing selections and offsets and release each borrowed buffer", () => {
	expect(adapter.run(["selection"]).trim()).toBe(`true true true 0
台 12 3 14.0 23.0 0
true 0`);
});
