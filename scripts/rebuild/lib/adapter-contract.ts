// The thread and ordering contract the terminal adapter must keep with
// several panes (`_docs/16-rebuild.md` → Terminal adapter and capability
// assignment). Each invariant cites the source lines that show it today and
// names the test that would catch a violation in the tracked host, so Phase 3
// can turn every entry into a test.

import type { CiteName } from "./adapter-cites";
import type { GuideRef } from "./adapter-model";

export interface Invariant {
	key: string;
	applies_to: "both" | "extracted-host" | "direct-vt";
	invariant: string;
	cites: CiteName[];
	guides: GuideRef[];
	catch_test: string;
	evidence: "source-inspected" | "unverified";
	settle_by?: string | undefined;
}

export const INVARIANTS: Invariant[] = [
	{
		key: "main-thread-calls",
		applies_to: "both",
		invariant:
			"Every call into the engine for a surface, the app or a config runs on the main thread; set_size is the one call the app's own comment says SwiftUI may make off it.",
		cites: ["viewIsNSView", "surfaceMainActor", "viewSizeMaybeOffMain"],
		guides: ["conventions#Threads"],
		catch_test:
			"Make the adapter type @MainActor and put dispatchPrecondition(condition: .onQueue(.main)) at each entry; a two-pane test that resizes, enters fullscreen and drags a split divider fails on any off-main call.",
		evidence: "unverified",
		settle_by:
			"Run that test in a Debug verify copy; the source shows the main actor for every caller except setSurfaceSize, whose comment says it may run off the main thread.",
	},
	{
		key: "wakeup-any-thread",
		applies_to: "extracted-host",
		invariant:
			"Wakeup may arrive on any engine thread and only schedules a tick on the main thread; it never ticks in place.",
		cites: ["wakeupAnyThread", "wakeupToMain", "engineMailboxWakes"],
		guides: [],
		catch_test:
			"Call the adapter's wakeup from 8 background threads 1,000 times each; every tick must run on the main thread and none may run inside another.",
		evidence: "source-inspected",
	},
	{
		key: "callbacks-on-main-in-tick",
		applies_to: "extracted-host",
		invariant:
			"Action, clipboard and close callbacks run on the main thread inside the tick, or inside the main-thread call that raised them, and a callback never starts another tick.",
		cites: [
			"engineTickDrains",
			"embedAction",
			"embedReadClipboard",
			"embedCloseSurface",
		],
		guides: [],
		catch_test:
			"Record each callback's thread and a tick depth counter in the adapter; a two-pane workload with titles, bells, clipboard writes and a close fails on a callback off the main thread or a depth above one.",
		evidence: "source-inspected",
	},
	{
		key: "drop-messages-for-freed-surface",
		applies_to: "both",
		invariant:
			"A queued event for a pane that has been freed is dropped, and the other panes keep receiving theirs.",
		cites: [
			"engineSurfaceMayBeGone",
			"engineSurfaceMailbox",
			"embedDeleteSurface",
		],
		guides: [],
		catch_test:
			"With two panes printing, queue a title change for pane A, free A before the next tick, then tick: no callback may reach A's view, and pane B's next title must arrive.",
		evidence: "source-inspected",
	},
	{
		key: "teardown-order",
		applies_to: "both",
		invariant:
			"Freeing a pane first unregisters it from the app, then stops its search thread, then stops and joins its renderer and IO threads, and frees memory last; other panes keep running.",
		cites: [
			"embedDeleteSurface",
			"engineStopSearchFirst",
			"engineRendererJoin",
			"engineIoJoin",
			"engineDeinitOrder",
		],
		guides: ["conventions#Handles"],
		catch_test:
			"Close one of two panes while both stream output under Thread Sanitizer; the run fails on a race, on a thread of the closed pane still alive after the free returns, or on the other pane missing output.",
		evidence: "source-inspected",
	},
	{
		key: "userdata-outlives-surface",
		applies_to: "both",
		invariant:
			"The engine holds each pane's view as unretained userdata until the surface is freed, so the view must stay alive until then, including when the free is deferred to a main-actor task.",
		cites: [
			"surfaceUserdataUnretained",
			"surfaceFreeOnMain",
			"surfaceFreeDeferred",
		],
		guides: ["guide-effects#Registering an effect"],
		catch_test:
			"Drop the last reference to a pane's view on a background task while its shell prints, under Address Sanitizer; the run fails on any callback that reaches the released view.",
		evidence: "unverified",
		settle_by:
			"That Address Sanitizer run: the source shows the deferred free and the unretained userdata, not whether a callback can land between them.",
	},
	{
		key: "clipboard-request-resolved-once",
		applies_to: "both",
		invariant:
			"Each started clipboard read is completed or denied exactly once, before its pane is freed.",
		cites: ["embedClipboardStateContract", "viewDeinitClipboard"],
		guides: ["guide-effects#Clipboard reads"],
		catch_test:
			"Close a pane with a clipboard confirmation pending; the adapter's request ledger must show exactly one deny for it and no completion after the free.",
		evidence: "source-inspected",
	},
	{
		key: "resize-focus-per-pane",
		applies_to: "both",
		invariant:
			"Resize and focus reach each pane's IO thread through that pane's own queue; a size read right after a resize may show the previous grid, and only the pane the user sees as focused holds focus.",
		cites: ["engineResizeQueued", "engineFocusQueued", "viewSetFocus"],
		guides: ["guide-scrollback#Resizing", "guide-input#Focus"],
		catch_test:
			"Resize two panes to different sizes in one run-loop turn and move focus between them; after the next tick each pane's grid must match its own size and exactly one pane may report focus.",
		evidence: "source-inspected",
	},
	{
		key: "config-apply-order",
		applies_to: "both",
		invariant:
			"A config change is applied on the main thread to every pane before the change notice is raised, and the caller may free its config right after.",
		cites: ["engineUpdateConfigMain", "configFreeOnDeinit"],
		guides: [],
		catch_test:
			"Reload a changed config with three panes; the change notice must follow the third pane's new value, and freeing the caller's config right after must not crash under Address Sanitizer.",
		evidence: "source-inspected",
	},
	{
		key: "app-outlives-surfaces",
		applies_to: "both",
		invariant:
			"The app is created from a finalized config before any pane and freed only after every pane is freed.",
		cites: [
			"configFinalize",
			"appNewAfterConfig",
			"embedAddSurface",
			"appFreeOnReplace",
		],
		guides: [],
		catch_test:
			"Quit with two panes open; the adapter's handle counter must reach zero panes before the app free, and a pane created before the app must fail.",
		evidence: "source-inspected",
	},
	{
		key: "serialize-terminal-handle",
		applies_to: "direct-vt",
		invariant:
			"Calls on one terminal handle, and on handles borrowed from it, never run at the same time; callbacks run inside the write call on the writing thread and never write to the same terminal.",
		cites: [],
		guides: ["conventions#Threads", "guide-effects#The rules for callbacks"],
		catch_test:
			"Wrap each terminal handle in an owner check that records the thread holding it; a two-pane test with an IO and a render thread per pane fails on overlapping calls, and an effect callback that writes to its own terminal is refused.",
		evidence: "source-inspected",
	},
	{
		key: "render-lock-scope",
		applies_to: "direct-vt",
		invariant:
			"The terminal lock is held only for ghostty_render_state_begin_update(); ghostty_render_state_end_update() and drawing run outside it.",
		cites: [],
		guides: ["guide-rendering#Two-phase updates"],
		catch_test:
			"Time the lock in a two-pane render under load; the test fails when a draw runs while the lock is held, or under Thread Sanitizer on a race between the IO and render threads.",
		evidence: "source-inspected",
	},
];
