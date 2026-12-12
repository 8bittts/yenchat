// What `leaks --traceTree` of macOS 27 prints for an object with one planted owner, from a small test program.

export const UNDO_TREE = `Tracing: <FakeSurface 0x103558460> [32]

Found 2 roots referencing: <FakeSurface 0x103558460> [32]

This is a reverse reference tree showing how the specified block is referenced.
The top node is the specified block, the next level down are blocks that reference that, and so on.
The number at the start of each line is the number of paths-to-roots going through that node.

    2 <FakeSurface 0x103558460> [32]
      2 <Closure context 0x10355ab90> [32]    +16: __strong [capture] 0x10355aba0
        1 <Closure context (unknown layout) 0x7ba0c40000> [48]    +40:  0x7ba0c40028
        + 1 <Closure context (unknown layout) 0x10355a750> [48]    +32:  0x10355a770
        +   1 <__NSMallocBlock__ 0x7ba0c18840> [48]  Foundation  thunk for @escaping @callee_guaranteed @Sendable (@in_guaranteed Any) -> ()  0x19e66..."    +40:  0x7ba0c18868
        +     1 <_NSUndoBlockInvocation 0x7ba1014510> [48]    +32: _handler 0x7ba1014530
        +       1 <_NSUndoEndMark 0x10355f580> [32]     +8: next 0x10355f588
        +         1 <_NSUndoStack 0x7ba1014540> [48]    +32: _head 0x7ba1014560
        +           1 <ExpiringUndoManager 0x10355ab20> [112]    +48: _undoStack 0x10355ab50
        +             1 Region owner __DATA __common: 'static Holder.undo' 0x102c70ab8
        1 Region Stack thread 0 __CFRunLoopRun (in CoreFoundation) + 2168 0x16d19d7a8
`;

export const SIDEBAR_TREE = `Tracing: <FakeSurface 0x10151c460> [32]

Found 1 root referencing: <FakeSurface 0x10151c460> [32]

This is a reverse reference tree showing how the specified block is referenced.
The top node is the specified block, the next level down are blocks that reference that, and so on.
The number at the start of each line is the number of paths-to-roots going through that node.

    1 <FakeSurface 0x10151c460> [32]
      1 <Swift._ContiguousArrayStorage<Swift.AnyObject> 0x10151c500> [48]    +32: countAndCapacity + 16 0x10151c520
        1 <FakeController 0x10151c4f0> [16]     +8: __strong tree 0x10151c4f8
          1 <Swift._ContiguousArrayStorage<Swift.AnyObject> 0x10151c4c0> [48]    +32: countAndCapacity + 16 0x10151c4e0
            1 <FakeSidebarModel 0x10151c480> [32]    +16: __strong tabs 0x10151c490
              1 Region owner __DATA __common: 'static Holder.sidebar' 0x100cecac0
`;

export const AUTORELEASE_TREE = `Tracing: <FakeSurface 0x10428c460> [32]

Found 2 roots referencing: <FakeSurface 0x10428c460> [32]

This is a reverse reference tree showing how the specified block is referenced.
The top node is the specified block, the next level down are blocks that reference that, and so on.
The number at the start of each line is the number of paths-to-roots going through that node.

    2 <FakeSurface 0x10428c460> [32]
      2 <@autoreleasepool content 0x752ec10000> [4096]    +56: __strong  0x752ec10038
        1 Region Stack thread 0 _CFRunLoopRunSpecificWithOptions (in CoreFoundation) + 96 0x16bbc5cc8 --> offset 64
        1 Region __DATA_DIRTY /usr/lib/dyld __DATA_DIRTY __common: '_main_thread' + 568 0x20a651538
`;

export const LEAK_TREE = `Tracing: <FakeSurface 0x104bb0460> [32]

Found 0 roots referencing: <FakeSurface 0x104bb0460> [32]

This is a reverse reference tree showing how the specified block is referenced.
The top node is the specified block, the next level down are blocks that reference that, and so on.
The number at the start of each line is the number of paths-to-roots going through that node.
`;
