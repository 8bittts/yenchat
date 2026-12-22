@preconcurrency import AppKit
import Testing
@testable import YEN

class MockView: NSView, Codable, Identifiable {
    let id: UUID

    init(id: UUID = UUID()) {
        self.id = id
        super.init(frame: .zero)
    }

    required init?(coder: NSCoder) { fatalError() }

    enum CodingKeys: CodingKey { case id }

    required init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.id = try c.decode(UUID.self, forKey: .id)
        super.init(frame: .zero)
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
    }
}

@MainActor
struct SplitTreeTests {
    private typealias Tree = SplitTree<MockView>

    private struct Unsplit: Error {}

    private func makeSplit(_ direction: Tree.NewDirection) throws -> (Tree, MockView, MockView) {
        let first = MockView()
        let second = MockView()
        return (try Tree(view: first).inserting(view: second, at: first, direction: direction), first, second)
    }

    /// 3 columns, the last 2 inside a split of their own.
    private func makeColumns() throws -> (Tree, MockView, MockView, MockView) {
        let (tree, first, second) = try makeSplit(.right)
        let third = MockView()
        return (try tree.inserting(view: third, at: second, direction: .right), first, second, third)
    }

    private func makeGrid() throws -> (tree: Tree, topLeft: MockView, topRight: MockView, bottomLeft: MockView, bottomRight: MockView) {
        let (row, topLeft, topRight) = try makeSplit(.right)
        let bottomLeft = MockView()
        let bottomRight = MockView()
        let tree = try row
            .inserting(view: bottomLeft, at: topLeft, direction: .down)
            .inserting(view: bottomRight, at: topRight, direction: .down)
        return (tree, topLeft, topRight, bottomLeft, bottomRight)
    }

    private func split(_ node: Tree.Node?) throws -> Tree.Node.Split {
        guard case .split(let split) = node else { throw Unsplit() }
        return split
    }

    // MARK: - Contents

    @Test func aTreeListsItsViewsInOrderAndFindsNoOther() throws {
        let (tree, first, second, third) = try makeColumns()
        #expect(tree.map(\.id) == [first.id, second.id, third.id])
        #expect(tree.count == 3)
        #expect(tree[1] === second)
        for view in [first, second, third] {
            #expect(tree.find(id: view.id) == .leaf(view: view))
            #expect(tree.root?.node(view: view) == .leaf(view: view))
            #expect(tree.contains(.leaf(view: view)))
        }

        let stranger = MockView()
        #expect(tree.find(id: stranger.id) == nil)
        #expect(tree.root?.node(view: stranger) == nil)
        #expect(!tree.contains(.leaf(view: stranger)))
    }

    @Test func removingAViewLeavesTheOthers() throws {
        let (tree, first, second) = try makeSplit(.right)
        #expect(tree.removing(.leaf(view: first)).map(\.id) == [second.id])
        #expect(tree.removing(.leaf(view: MockView())).map(\.id) == [first.id, second.id])
        #expect(Tree(view: first).removing(.leaf(view: first)).isEmpty)
    }

    @Test func replacingAViewLeavesTheOthers() throws {
        let (tree, first, second) = try makeSplit(.right)
        for replacement in [MockView(), second] {
            let replaced = try tree.replacing(node: .leaf(view: second), with: .leaf(view: replacement))
            #expect(replaced.map(\.id) == [first.id, replacement.id])
        }
    }

    @Test func aSavedTreeKeepsItsSplitAndItsZoom() throws {
        let (tree, first, second) = try makeSplit(.right)
        for zoomed in [nil, second] {
            let saved = try JSONEncoder().encode(Tree(root: tree.root, zoomed: zoomed.map { .leaf(view: $0) }))
            let read = try JSONDecoder().decode(Tree.self, from: saved)
            #expect(read.isSplit)
            #expect(read.map(\.id) == [first.id, second.id])
            #expect(read.zoomed?.leaves().map(\.id) == zoomed.map { [$0.id] })
        }
    }

    // MARK: - Focus

    @Test func focusWrapsInOrderButStopsAtAnEdge() throws {
        let (tree, left, right) = try makeSplit(.right)
        let moves: [(from: MockView, direction: Tree.FocusDirection, target: MockView?)] = [
            (left, .next, right),
            (right, .next, left),
            (right, .previous, left),
            (left, .previous, right),
            (right, .spatial(.left), left),
            (left, .spatial(.left), nil),
        ]
        for move in moves {
            #expect(tree.focusTarget(for: move.direction, from: .leaf(view: move.from)) === move.target, "\(move.direction)")
        }
        #expect(Tree(view: left).focusTarget(for: .next, from: .leaf(view: left)) === left)
        #expect(Tree().focusTarget(for: .next, from: .leaf(view: left)) == nil)
    }

    // MARK: - Zoom

    @Test func onlyAViewInASplitCanBeZoomed() throws {
        let (tree, first, _) = try makeSplit(.right)
        #expect(Tree(root: tree.root, zoomed: .leaf(view: first)).isZoomed)
        for unzoomable in [
            Tree(root: .leaf(view: first), zoomed: .leaf(view: first)),
            Tree(root: tree.root, zoomed: .leaf(view: MockView())),
        ] {
            #expect(unzoomable.zoomed == nil)
            #expect(!unzoomable.isZoomed)
        }
    }

    @Test func theZoomEndsWithItsViewOrWithTheLastSplit() throws {
        let (tree, first, second, third) = try makeColumns()
        let zoomed = Tree(root: tree.root, zoomed: .leaf(view: second))
        #expect(zoomed.removing(.leaf(view: second)).zoomed == nil)

        let twoLeft = zoomed.removing(.leaf(view: first))
        #expect(twoLeft.zoomed == .leaf(view: second))
        #expect(twoLeft.isZoomed)

        let oneLeft = twoLeft.removing(.leaf(view: third))
        #expect(!oneLeft.isSplit)
        #expect(oneLeft.zoomed == nil)
    }

    // MARK: - Ratios

    @Test func equalizedGivesEachColumnTheSameWidth() throws {
        let (tree, _, _, _) = try makeColumns()
        #expect(try split(tree.root).ratio == 0.5)

        let outer = try split(tree.equalized().root)
        #expect(abs(outer.ratio - 1.0 / 3.0) < 0.001)
        #expect(abs(try split(outer.right).ratio - 0.5) < 0.001)
    }

    @Test func resizingMovesTheSplitByPixelsAndKeepsATenthForEachSide() throws {
        let wide = CGRect(x: 0, y: 0, width: 1000, height: 500)
        let tall = CGRect(x: 0, y: 0, width: 500, height: 1000)
        let cases: [(Tree.Spatial.Direction, Tree.NewDirection, CGRect, UInt16, Double)] = [
            (.right, .right, wide, 100, 0.6),
            (.left, .right, wide, 50, 0.45),
            (.down, .down, tall, 200, 0.7),
            (.up, .down, tall, 50, 0.45),
            (.right, .right, wide, 900, 0.9),
            (.up, .down, tall, 900, 0.1),
        ]
        for (direction, layout, bounds, pixels, ratio) in cases {
            let (tree, first, _) = try makeSplit(layout)
            let resized = try tree.resizing(node: .leaf(view: first), by: pixels, in: direction, with: bounds)
            #expect(abs(try split(resized.root).ratio - ratio) < 0.001, "\(direction) by \(pixels)")
        }
    }

    // MARK: - Structural identity

    /// SwiftUI rebuilds the panes when the identity changes, so a resize must not change it.
    @Test func theIdentityFollowsTheViewsAndTheirArrangementButNotTheRatio() throws {
        let (tree, first, second) = try makeSplit(.right)
        let resized = try tree.resizing(
            node: .leaf(view: first), by: 100, in: .right, with: CGRect(x: 0, y: 0, width: 1000, height: 500)
        )
        #expect(Set([tree.structuralIdentity, resized.structuralIdentity]).count == 1)

        let others = [
            try tree.inserting(view: MockView(), at: second, direction: .down),
            try makeSplit(.right).0,
            try Tree(view: first).inserting(view: second, at: first, direction: .down),
        ]
        #expect(Set((others + [tree]).map(\.structuralIdentity)).count == 4)

        let parts = try split(tree.root)
        let nodes = [try #require(tree.root), parts.left, parts.right]
        #expect(Set(nodes.map(\.structuralIdentity)).count == 3)
    }

    // MARK: - Bounds

    @Test func viewBoundsAddUpAlongASplitAndTakeTheLargestAcrossIt() throws {
        for (direction, size) in [
            (Tree.NewDirection.right, CGSize(width: 600, height: 500)),
            (.down, CGSize(width: 400, height: 800)),
        ] {
            let (tree, first, second) = try makeSplit(direction)
            first.frame.size = CGSize(width: 400, height: 300)
            second.frame.size = CGSize(width: 200, height: 500)
            #expect(tree.viewBounds() == size)
        }
        #expect(Tree().viewBounds() == .zero)
    }

    @Test func eachViewGetsItsPartOfTheContainer() throws {
        let (row, left, right) = try makeSplit(.right)
        let narrow = try #require(row.root).resizing(to: 0.3)
        let columns = narrow.calculateViewBounds(in: CGRect(x: 0, y: 0, width: 1000, height: 400))
        #expect(columns.map(\.view.id) == [left.id, right.id])
        #expect(columns.map(\.bounds) == [
            CGRect(x: 0, y: 0, width: 300, height: 400), CGRect(x: 300, y: 0, width: 700, height: 400),
        ])
        let leaf = Tree.Node.leaf(view: left)
        #expect(leaf.resizing(to: 0.7) == leaf)

        let grid = try makeGrid()
        let cells = try #require(grid.tree.root)
            .calculateViewBounds(in: CGRect(x: 0, y: 0, width: 1000, height: 800))
        #expect(cells.count == 4)
        for (view, x, y) in [
            (grid.topLeft, 0, 400), (grid.topRight, 500, 400), (grid.bottomLeft, 0, 0), (grid.bottomRight, 500, 0),
        ] {
            #expect(cells.first { $0.view === view }?.bounds == CGRect(x: x, y: y, width: 500, height: 400))
        }
    }

    @Test func aSlotKnowsItsNeighborsAndTheEdgesItTouches() throws {
        let sides: [(side: Tree.Spatial.Direction, layout: Tree.NewDirection, across: Tree.Spatial.Direction)] = [
            (.left, .right, .up),
            (.right, .right, .down),
            (.up, .down, .left),
            (.down, .down, .right),
        ]
        for (side, layout, across) in sides {
            let (tree, first, second) = try makeSplit(layout)
            let spatial = try #require(tree.root).spatial(within: CGSize(width: 1000, height: 500))
            let isFirst = side == .left || side == .up
            let outer = Tree.Node.leaf(view: isFirst ? first : second)
            let inner = Tree.Node.leaf(view: isFirst ? second : first)
            #expect(spatial.slots(in: side, from: inner).map(\.node) == [outer], "\(side)")
            #expect(spatial.slots(in: side, from: outer).isEmpty, "\(side)")
            #expect(spatial.slots(in: across, from: outer).isEmpty, "\(across)")
            #expect(spatial.doesBorder(side: side, from: outer), "\(side)")
            #expect(!spatial.doesBorder(side: side, from: inner), "\(side)")
        }

        let grid = try makeGrid()
        let cells = try #require(grid.tree.root).spatial(within: CGSize(width: 1000, height: 800))
        for (from, side, neighbor) in [
            (grid.topLeft, Tree.Spatial.Direction.right, grid.topRight),
            (grid.topLeft, .down, grid.bottomLeft),
            (grid.bottomRight, .left, grid.bottomLeft),
            (grid.bottomRight, .up, grid.topRight),
        ] {
            #expect(cells.slots(in: side, from: .leaf(view: from)).contains { $0.node == .leaf(view: neighbor) }, "\(side)")
        }
    }
}
