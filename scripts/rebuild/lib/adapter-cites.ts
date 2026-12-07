// The source lines the adapter operations and the thread contract cite, by
// short name. Each is a file of the generated mirror (`yen-terminal/ghostty`,
// the source YEN built at the engine pin) and text that occurs on exactly one
// line of it; `42-adapter-operations.ts` resolves the line numbers into
// `rebuild/adapter/sources.json` and fails when a text matches zero or two lines.

import type { Cite } from "./adapter-model";

const APP = "macos/Sources/YEN/Ghostty.App.swift";
const SURFACE = "macos/Sources/YEN/Ghostty.Surface.swift";
const VIEW = "macos/Sources/YEN/Surface View/SurfaceView_AppKit.swift";
const CONFIG = "macos/Sources/YEN/Ghostty.Config.swift";
const EMBED = "src/apprt/embedded.zig";
const CORE_APP = "src/App.zig";
const CORE_SURFACE = "src/Surface.zig";

export const CITES = {
	appUserdataUnretained: {
		path: APP,
		contains: "userdata: Unmanaged.passUnretained(self).toOpaque(),",
	},
	appRuntimeConfig: {
		path: APP,
		contains: "var runtime_cfg = yen_runtime_config_s(",
	},
	appNewAfterConfig: {
		path: APP,
		contains: "guard let app = yen_app_new(&runtime_cfg, cConfig) else {",
	},
	appFreeOnReplace: { path: APP, contains: "yen_app_free(old)" },
	appTick: { path: APP, contains: "yen_app_tick(app)" },
	wakeupAnyThread: {
		path: APP,
		contains:
			"// Wakeup can be called from any thread so we schedule the app tick",
	},
	wakeupToMain: {
		path: APP,
		contains: "DispatchQueue.main.async { state.appTick() }",
	},
	actionTargets: {
		path: APP,
		contains: "case YEN_TARGET_APP, YEN_TARGET_SURFACE:",
	},
	closeSurfaceNotification: {
		path: APP,
		contains:
			"NotificationCenter.default.post(name: Notification.yenCloseSurface, object: surface, userInfo: [",
	},
	surfaceUserdataUnretained: {
		path: APP,
		contains:
			"return Unmanaged<SurfaceView>.fromOpaque(userdata!).takeUnretainedValue()",
	},
	surfaceMainActor: { path: SURFACE, contains: "final class Surface {" },
	surfaceFreeOnMain: {
		path: SURFACE,
		contains: "guard !Thread.isMainThread else {",
	},
	surfaceFreeDeferred: {
		path: SURFACE,
		contains: "Task.detached { @MainActor in",
	},
	viewIsNSView: {
		path: "macos/Sources/YEN/Surface View/OSSurfaceView.swift",
		contains: "class OSSurfaceView: NSView, ObservableObject {",
	},
	viewSurfaceNew: {
		path: VIEW,
		contains: "yen_surface_new(app, &surface_cfg_c)",
	},
	viewDeinitSessions: {
		path: VIEW,
		contains: "PersistentSessions.paneDidClose(self.id)",
	},
	viewDeinitClipboard: {
		path: VIEW,
		contains: "// Resolve clipboard callback state while surfaceModel is still",
	},
	viewSizeMaybeOffMain: {
		path: VIEW,
		contains:
			"// DispatchQueue required since this may be called by SwiftUI off",
	},
	viewSetSize: {
		path: VIEW,
		contains: "yen_surface_set_size(surface, width, height)",
	},
	viewSetFocus: {
		path: VIEW,
		contains: "yen_surface_set_focus(surface, focused)",
	},
	configNew: {
		path: CONFIG,
		contains: "guard let cfg = yen_config_new() else {",
	},
	configFinalize: { path: CONFIG, contains: "yen_config_finalize(cfg)" },
	configFreeOnDeinit: { path: CONFIG, contains: "yen_config_free(config)" },
	mainInit: {
		path: "macos/Sources/App/main.swift",
		contains: "if yen_init(UInt(engineCount), engineArgv) != YEN_SUCCESS {",
	},
	mainCliAction: {
		path: "macos/Sources/App/main.swift",
		contains: "yen_cli_try_action()",
	},
	globalTapMainRunLoop: {
		path: "macos/Sources/Features/Global Keybinds/GlobalEventTap.swift",
		contains: "CFRunLoopGetMain(),",
	},
	inspectorRender: {
		path: "macos/Sources/YEN/Ghostty.Inspector.swift",
		contains: "yen_inspector_metal_render(",
	},
	engineMailboxWakes: { path: CORE_APP, contains: "self.rt_app.wakeup();" },
	engineMailboxThreads: {
		path: CORE_APP,
		contains:
			"/// Mailbox is the way that other threads send the app thread messages.",
	},
	engineTickDrains: { path: CORE_APP, contains: "try self.drainMailbox();" },
	engineSurfaceMayBeGone: {
		path: CORE_APP,
		contains: "// The surface may have closed before we handled the message.",
	},
	engineUpdateConfigMain: {
		path: CORE_APP,
		contains:
			"/// called from the main thread. The caller owns the config memory. The",
	},
	engineSurfaceMailbox: {
		path: "src/apprt/surface.zig",
		contains: "// Surface message sending is actually implemented on the app",
	},
	engineRendererThread: {
		path: CORE_SURFACE,
		contains: 'self.renderer_thr.setName(global.io(), "renderer")',
	},
	engineIoThread: {
		path: CORE_SURFACE,
		contains: 'self.io_thr.setName(global.io(), "io")',
	},
	engineSearchJoin: { path: CORE_SURFACE, contains: "self.thread.join();" },
	engineStopSearchFirst: {
		path: CORE_SURFACE,
		contains: "if (self.search) |*s| s.deinit();",
	},
	engineRendererJoin: {
		path: CORE_SURFACE,
		contains: "self.renderer_thr.join();",
	},
	engineIoJoin: { path: CORE_SURFACE, contains: "self.io_thr.join();" },
	engineDeinitOrder: {
		path: CORE_SURFACE,
		contains:
			"// The renderer must be deinitialized before the renderer thread:",
	},
	engineResizeQueued: {
		path: CORE_SURFACE,
		contains: "fn resize(self: *Surface, size: rendererpkg.ScreenSize) !void {",
	},
	engineFocusQueued: {
		path: CORE_SURFACE,
		contains: "self.queueIo(.{ .focused = focused }, .unlocked);",
	},
	engineClipboardReadMessage: {
		path: CORE_SURFACE,
		contains: ".clipboard_read => |clipboard| {",
	},
	embedAddSurface: {
		path: EMBED,
		contains: "try app.core_app.addSurface(self);",
	},
	embedDeleteSurface: {
		path: EMBED,
		contains: "self.app.core_app.deleteSurface(self);",
	},
	embedReadClipboard: {
		path: EMBED,
		contains: "const result = self.app.opts.read_clipboard(",
	},
	embedClipboardStateContract: {
		path: EMBED,
		contains: "/// complete_clipboard_request or deny_clipboard_request must",
	},
	embedWriteClipboard: {
		path: EMBED,
		contains: "self.app.opts.write_clipboard(",
	},
	embedCloseSurface: {
		path: EMBED,
		contains: "const func = self.app.opts.close_surface orelse {",
	},
	embedAction: { path: EMBED, contains: "return self.opts.action(" },
	embedSetSize: {
		path: EMBED,
		contains:
			"export fn yen_surface_set_size(surface: *Surface, w: u32, h: u32) void {",
	},
	embedOcclusion: {
		path: EMBED,
		contains:
			"export fn yen_surface_set_occlusion(surface: *Surface, visible: bool) void {",
	},
	embedKey: { path: EMBED, contains: "export fn yen_surface_key(" },
	embedTtyNameOwned: {
		path: EMBED,
		contains: "/// freed by the caller via yen_string_free.",
	},
	embedFreeText: {
		path: EMBED,
		contains: "export fn yen_surface_free_text(_: *Surface, ptr: *Text) void {",
	},
	cliDoesNotReturn: {
		path: "src/main_c.zig",
		contains: "/// false. If there is an action then this doesn't return.",
	},
	configGetExport: {
		path: "src/config/CApi.zig",
		contains: "export fn yen_config_get(",
	},
} as const satisfies Record<string, Cite>;

export type CiteName = keyof typeof CITES;
