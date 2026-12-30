import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { swiftBlock } from "./fixtures/swift-block";
import { SwiftProgram } from "./fixtures/swift-program";

const program = new SwiftProgram([], () => {
	const source = readFileSync(
		"yen-terminal/overlays/macos/Sources/YEN/EngineBoundary.swift",
		"utf8",
	);
	const values = readFileSync(
		"yen-terminal/overlays/macos/Sources/YEN/EngineValues.swift",
		"utf8",
	);
	const declaration = (head: string, from = source) =>
		`${head} ${swiftBlock(from, head)}`;
	return `
import Foundation
struct yen_action_goto_tab_e: Equatable { let rawValue: Int32 }
let YEN_GOTO_TAB_PREVIOUS = yen_action_goto_tab_e(rawValue:-1)
let YEN_GOTO_TAB_NEXT = yen_action_goto_tab_e(rawValue:-2)
let YEN_GOTO_TAB_LAST = yen_action_goto_tab_e(rawValue:-3)
typealias yen_action_split_direction_e = Int
let YEN_SPLIT_DIRECTION_LEFT = 40, YEN_SPLIT_DIRECTION_RIGHT = 10
let YEN_SPLIT_DIRECTION_UP = 30, YEN_SPLIT_DIRECTION_DOWN = 20
enum TerminalCommand { enum Direction { case left,right,up,down } }
${declaration("enum TabDestination")}
${declaration("extension TabDestination", values)}
${declaration("extension TerminalCommand.Direction", values)}
struct NSEvent {
    let characters: String?
    func yenKeyEvent(_ action:Int) -> Key { Key() }
}
let YEN_ACTION_PRESS = 0
struct Key { var text: UnsafePointer<CChar>? }
func yen_config_key_is_binding(_ config:Int, _ event:Key) -> Bool {
    print("query", String(cString:event.text!))
    return config == 1
}
func yen_app_key(_ app:Int, _ event:Key) -> Bool {
    print("dispatch", event.text.map { String(cString:$0) } ?? "raw")
    return app == 1
}
struct App {
    struct Config { let config: Int? }
    let app: Int?
    let config: Config
    ${declaration("func handleKeyPress(_ event: NSEvent, bindingsOnly: Bool) -> Bool")}
}
if CommandLine.arguments.count == 1 {
    for (value, selected) in [(-1,0),(-2,2),(-3,0),(2,0),(99,1),(0,1),(-4,0)] {
        let tab = TabDestination(.init(rawValue:Int32(value)))
        print(tab?.index(count:3,selected:selected) ?? -1)
    }
    print(TabDestination(.init(rawValue:1))?.index(count:0,selected:nil) ?? -1)
    for d in [40,10,30,20,99] { print(TerminalCommand.Direction(native:d).map { String(describing:$0) } ?? "nil") }
} else {
    for (app,config,bound) in [(nil,1,true),(1,nil,true),(1,0,true),(0,1,true),(1,1,true),(1,nil,false)] as [(Int?,Int?,Bool)] {
        print(App(app:app,config:.init(config:config)).handleKeyPress(.init(characters:"台"),bindingsOnly:bound))
    }
}
`;
});
test("tab navigation wraps, clamps positive indices and rejects invalid destinations and split directions", () => {
	expect(program.run([]).trim().split("\n")).toEqual([
		"2",
		"0",
		"2",
		"1",
		"2",
		"-1",
		"-1",
		"-1",
		"left",
		"right",
		"up",
		"down",
		"nil",
	]);
});
test("bound keys carry text and fall through when unhandled, raw keys bypass the binding query", () => {
	expect(program.run(["keys"]).trim()).toBe(`false
false
query 台
false
query 台
dispatch 台
false
query 台
dispatch 台
true
dispatch raw
true`);
});
