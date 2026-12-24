# YEN VT pane

This Swift package exercises a local PTY, terminal state, input and CoreGraphics drawing outside the app.
Use the [pane runner](../_docs/16-rebuild.md#check-the-vt-pane) to supply the verified binary and generated version in an isolated directory.
The offscreen atlas and glyph pass tests require a Metal device for texture readback and comparison with CoreGraphics.
The shipping app still uses YENKit.
