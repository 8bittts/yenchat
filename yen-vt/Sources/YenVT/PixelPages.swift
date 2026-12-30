/// The bytes of a picture in pages of their own, which leave the process with it. malloc keeps a freed large block.
final class PixelPages: @unchecked Sendable {
    let bytes: UnsafeRawBufferPointer

    /// Nil without a byte or without memory. `fill` writes every byte, because the pages can hold an older picture.
    init?(count: Int, fill: (UnsafeMutableRawBufferPointer) -> Void) {
        guard count > 0, let start = PageAllocator.map(PageAllocator.pages(count)) else { return nil }
        let pages = UnsafeMutableRawBufferPointer(start: start, count: count)
        fill(pages)
        bytes = UnsafeRawBufferPointer(pages)
    }

    deinit {
        let start = Int(bitPattern: bytes.baseAddress)
        PageAllocator.release(start..<start + PageAllocator.pages(bytes.count))
    }
}
