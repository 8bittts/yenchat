// Derived from Ghostty, src/font/sprite/draw/*.zig. This notice covers every file here whose name has Sprite in it.
//
// MIT License
//
// Copyright (c) 2024 Mitchell Hashimoto, Ghostty contributors
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all
// copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
// SOFTWARE.

/// Characters that the engine draws itself so that they meet at the cell edges.
enum Sprite {
    /// True for a character that the font does not draw, at every cell size.
    static func covers(_ code: UInt32) -> Bool { painter(code) != nil }

    /// Coverage of one cell with its quarter-cell margin, or nil when the font draws the character.
    static func mask(_ code: UInt32, width: Int, height: Int, light: Int) -> [UInt8]? {
        guard width > 0, height > 0, (1...min(width, height)).contains(light), let paint = painter(code) else { return nil }
        var canvas = SpriteCanvas(width: width, height: height, light: light)
        paint(&canvas)
        return canvas.mask
    }

    private static func painter(_ code: UInt32) -> ((inout SpriteCanvas) -> Void)? {
        switch code {
        case 0x256D...0x2570: { $0.corner(Int(code - 0x256D)) }
        case 0x2571...0x2573: { $0.diagonals(rising: code != 0x2572, falling: code != 0x2571) }
        case 0x2580...0x259F: { $0.block(code) }
        case 0x25E2...0x25E5, 0x25F8...0x25FA, 0x25FF: { $0.cornerTriangle(code) }
        case 0x2800...0x28FF: { $0.braille(UInt8(truncatingIfNeeded: code)) }
        case 0xE0B0...0xE0BF, 0xE0D2, 0xE0D4: { $0.powerline(code) }
        case 0xF5D0...0xF60D: { $0.branch(code) }
        case 0x1FB00...0x1FBAF, 0x1FBBD...0x1FBBF, 0x1FBCE...0x1FBEF: { $0.legacy(code) }
        case 0x1CC1B...0x1CC1E, 0x1CC21...0x1CC3F, 0x1CD00...0x1CDE5, 0x1CE00, 0x1CE01, 0x1CE0B, 0x1CE0C,
             0x1CE16...0x1CE19, 0x1CE51...0x1CEAF: { $0.supplement(code) }
        default: nil
        }
    }
}
