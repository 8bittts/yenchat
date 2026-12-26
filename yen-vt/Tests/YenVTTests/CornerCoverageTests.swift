import CryptoKit
import Foundation
import Testing
@testable import YenVT

struct CornerCoverageTests {
    @Test func roundedCornerCoverage() throws {
        // Pinned U+2500 sheets, full padded alpha planes in scalar order.
        for (w, h, t, expected) in [
            (9, 17, 1, "29d6220cbea3ed0e6a1764e50dc3c2b25c4cdf752c8ddd3f06676d105b33cb22"),
            (11, 21, 2, "dc15b66dacaa7f4aefac8fb567eb8e406afe9ce614b8665da911ca4df457eda7"),
            (12, 24, 3, "3f91c9104a6fada3313fa33b9611a296a0039b526b81dc633efc8ad576762fc1"),
            (18, 36, 4, "1a2de981f67bcce4603913b90c1acb851f312feb1508d69f8d7639e1eb2cef76")
        ] {
            let pitch = w + 2 * (w / 4)
            var bytes = Data()
            for code in UInt32(0x256D)...0x2570 {
                let mask = try #require(BoxCorner.mask(code, width: w, height: h, light: t))
                try #require(mask.count == pitch * (h + 2 * (h / 4)))
                if w == 12 {
                    let x = code == 0x256E || code == 0x256F ? 6 : 4
                    let y = code <= 0x256E ? 15 : 7
                    #expect(mask[(y + h / 4) * pitch + x + w / 4] == (code == 0x256E || code == 0x2570 ? 207 : 223))
                }
                bytes.append(contentsOf: mask)
            }
            let hash = Data(SHA256.hash(data: bytes)).map { String(format: "%02x", $0) }.joined()
            #expect(hash == expected)
        }
    }
}

extension CornerCoverageTests {
    @Test func reversedCornerJoinsKeepPaddedInk() throws {
        // Pinned 8×8+3 raster. Rounding the center places the radius beyond the top and left edges.
        for code in UInt32(0x256D)...0x2570 {
            let mask = try #require(BoxCorner.mask(code, width: 8, height: 8, light: 3))
            try #require(mask.count == 144)
            if code == 0x256E || code == 0x256F {
                let left = [mask[49], mask[61], mask[73]]
                #expect(left == (code == 0x256E ? [127, 127, 175] : [175, 127, 127]))
            }
            if code == 0x256F || code == 0x2570 {
                #expect(Array(mask.prefix(12)) == [0, 0, 0, 0, 127, 255, 127, 0, 0, 0, 0, 0])
            }
        }
    }
}
