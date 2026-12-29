// Source text of an upstream revision, as small as the surface list accepts.

import { SOURCES } from "../../scripts/rebuild/lib/host-surface";

export const CONFIG = (extra = "") => `/// Config is the main config struct.
const std = @import("std");

const Config = @This();

/// The font family.
@"font-family": RepeatableString = .{},

/// The font size.
@"font-size": f32 = switch (builtin.target.os.tag) {
    // On macOS bigger.
    .macos => 13,
    else => 12,
},
${extra}
term: []const u8 = "xterm-ghostty",

_arena: ?ArenaAllocator = null,
${Array.from({ length: 50 }, (_, i) => `@"filler-${i}": bool = false,`).join("\n")}

pub fn load() void {}
`;
export const BINDING = `pub const Action = union(enum) {
    ignore,
    csi: []const u8,
${Array.from({ length: 20 }, (_, i) => `    action_${i},`).join("\n")}

    pub const Key = @typeInfo(Action).@"union".tag_type.?;
};
`;
export const HEADER = `typedef enum {
${Array.from({ length: 10 }, (_, i) => `  GHOSTTY_ACTION_T${i},`).join("\n")}
  GHOSTTY_ACTION_QUIT,
} ghostty_action_tag_e;

${Array.from({ length: 10 }, (_, i) => `GHOSTTY_API void ghostty_app_f${i}(void);`).join("\n")}
`;
export const CLI = `pub const Action = enum {
    version,
    help,
    @"list-fonts",
    @"show-config",
    boo,

    pub fn detectSpecialCase() void {}
};
`;
export const VT = `#include <ghostty/vt/a.h>
${Array.from({ length: 10 }, (_, i) => `GHOSTTY_API int ghostty_vt_f${i}(int a,\n    int b);`).join("\n")}
`;
export const surfaceFiles = (config = CONFIG()) =>
	new Map<string, string>([
		[SOURCES.config, config],
		[SOURCES.binding, BINDING],
		[SOURCES.header, HEADER],
		[SOURCES.cli, CLI],
		[`${SOURCES.vt}.h`, VT],
	]);
