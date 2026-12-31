# YEN VT pane

This Swift package supplies the direct pane for [Debug and opt-in ReleaseLocal builds](../_docs/16-rebuild.md#check-vt-at-debug-startup).
It handles the PTY, terminal state, input, settings and Metal rendering.
The offscreen tests use CoreGraphics as a drawing reference.
Use the [pane runner](../_docs/16-rebuild.md#check-the-vt-pane) to supply the verified binary and generated version in an isolated directory.
The offscreen atlas and glyph pass tests require a Metal device for texture readback and comparison with CoreGraphics.
The shipping app still uses YENKit.
