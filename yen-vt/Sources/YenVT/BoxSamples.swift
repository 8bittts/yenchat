import Foundation

extension GlyphPage {
    /// The ink of a sprite and its place in the cell, or nil when the font draws the character.
    static func sampledBox(_ text: String, grid: PhysicalFont, limit: Int) throws -> (CGRect, [UInt8])? {
        let w = grid.width, h = grid.height
        guard let scalar = text.unicodeScalars.first, text.unicodeScalars.count == 1,
              Sprite.covers(scalar.value) else { return nil }
        // Settings can make a cell of 65535 pixels, and its drawing takes gigabytes.
        guard w <= limit, h <= limit else { throw Full() }
        guard let mask = Sprite.mask(scalar.value, width: w, height: h, light: grid.grid.boxThickness) else { return nil }
        return crop(mask, stride: w + 2 * (w / 4), px: w / 4, py: h / 4)
    }

    private static func crop(_ mask: [UInt8], stride: Int, px: Int, py: Int) -> (CGRect, [UInt8]) {
        var left = stride, top = mask.count / stride, right = -1, bottom = -1
        for i in mask.indices where mask[i] != 0 {
            let (y, x) = i.quotientAndRemainder(dividingBy: stride)
            left = min(left, x)
            right = max(right, x)
            top = min(top, y)
            bottom = max(bottom, y)
        }
        guard right >= left else { return (CGRect(x: 0, y: 0, width: 1, height: 1), [0]) }
        let rect = CGRect(x: left - px, y: top - py, width: right - left + 1, height: bottom - top + 1)
        var cropped = [UInt8]()
        cropped.reserveCapacity((right - left + 1) * (bottom - top + 1))
        for y in top...bottom {
            cropped.append(contentsOf: mask[(y * stride + left)...(y * stride + right)])
        }
        return (rect, cropped)
    }
}
