import Combine
import CoreGraphics

/// The drag going on in one `ReorderableSections`, which the space it is shown in (`reorderArea`) runs, draws and
/// keeps still: the item a finger holds, and once it moves along the page, where the finger is and the row of the
/// layout the item would go before. Locations are global: the rows of a `List` cannot see a space named around it.
@MainActor
public final class ReorderSession<SectionID: Hashable, ItemID: Hashable>: ObservableObject {

    public typealias Key = ReorderLayout<SectionID, ItemID>.Key

    /// An item being moved: where the finger is, the index of the row it would go before, where the line showing
    /// that place is, and the item it would go under instead while the finger is over the middle of one that takes it.
    public struct Drag: Equatable {
        public let item: ItemID
        public var location: CGPoint
        public var target: Int
        public var lineY: CGFloat
        public var onto: ItemID?

        /// Where the item would go, which changes less often than where the finger is.
        public var spot: Spot { Spot(target: target, onto: onto) }

        /// Before which row, or under which item, a dragged item would go.
        public struct Spot: Equatable {
            public let target: Int
            public let onto: ItemID?
        }
    }

    // MARK: - Published Properties
    /// The item a finger holds, before and while it moves it.
    @Published public private(set) var held: ItemID?
    @Published public private(set) var drag: Drag?
    /// Counted up each time a hold begins, for its haptic.
    @Published public private(set) var holds = 0
    /// The groups as the last move left them, until the groups shown follow it.
    @Published var moved: [ReorderSection<SectionID, ItemID>]?

    /// The groups shown.
    var sections: [ReorderSection<SectionID, ItemID>] = []
    /// Where each row is laid out.
    var frames: [Key: CGRect] = [:]

    /// Set from the moment a hold is long enough until its first report says where the finger is.
    private var pressing = false
    /// Where the finger of a hold was when it began.
    private var holdStart: CGPoint?

    /// How far above or below an item a finger may be held and still lift it, the gap between rows.
    private static var slack: CGFloat { 12 }

    // MARK: - Init
    public init() {}

    // MARK: - Methods
    public var isActive: Bool { held != nil }

    /// The rows as they show now.
    var layout: ReorderLayout<SectionID, ItemID> { ReorderLayout(sections: moved ?? sections) }

    /// A finger was held long enough somewhere in the space; its first report decides which item it lifts.
    func pressed() {
        pressing = true
    }

    /// The finger of a hold is at `location`: the first report lifts the item under it when `canMove` allows it, and
    /// once the finger moves along the page the item moves with it. Over the middle of an item that `canNest` lets
    /// the held one go under, the held item would go under it.
    func pressMoved(
        to location: CGPoint,
        canNest: (ItemID, ItemID) -> Bool = { _, _ in false },
        canMove: (ItemID) -> Bool
    ) {
        if pressing {
            pressing = false
            if let item = item(at: location.y), canMove(item) { lift(item, at: location) }
            return
        }
        guard let item = held, let start = holdStart else { return }
        guard drag != nil || abs(location.y - start.y) > DragReorder.moveThreshold else { return }
        let order = layout.rows.map(\.key)
        let target = DragReorder.target(at: location.y, in: order, frames: frames, moving: [.item(item)])
        drag = Drag(
            item: item,
            location: location,
            target: target,
            lineY: DragReorder.lineY(for: target, in: order, frames: frames),
            onto: nestTarget(at: location.y, for: item, canNest: canNest)
        )
    }

    /// The finger holding an item lifted: the move it makes, or `nil` when it did not move or lands where it was.
    func pressEnded() -> ReorderMove<SectionID, ItemID>? {
        defer { cancelled() }
        let layout = layout
        guard let drag, let source = layout.rows.firstIndex(where: { $0.key == .item(drag.item) }) else { return nil }
        if let onto = drag.onto { return layout.nest(drag.item, onto: onto) }
        return layout.move(from: source, to: drag.target)
    }

    /// The hold ended without the finger lifting (the system took the touch), or it was handled.
    func cancelled() {
        pressing = false
        held = nil
        holdStart = nil
        drag = nil
    }
}

// MARK: - Private
private extension ReorderSession {

    func lift(_ item: ItemID, at location: CGPoint) {
        held = item
        holdStart = location
        holds += 1
    }

    /// The item whose middle half holds `top` and that `canNest` lets `item` go under.
    func nestTarget(at top: CGFloat, for item: ItemID, canNest: (ItemID, ItemID) -> Bool) -> ItemID? {
        frames.first { key, frame in
            guard case .item(let other) = key, other != item else { return false }
            let band = frame.height / 4
            return frame.minY + band < top && top < frame.maxY - band && canNest(item, other)
        }.flatMap { key, _ in
            if case .item(let other) = key { other } else { nil }
        }
    }

    /// The item laid out at `top`, or within `slack` of it, the nearest one when several are.
    func item(at top: CGFloat) -> ItemID? {
        let near = frames.compactMap { key, frame -> (item: ItemID, distance: CGFloat)? in
            guard case .item(let item) = key, frame.minY - Self.slack <= top, top <= frame.maxY + Self.slack else {
                return nil
            }
            return (item, abs(frame.midY - top))
        }
        return near.min { $0.distance < $1.distance }?.item
    }
}
