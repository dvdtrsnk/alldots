import Combine
import CoreGraphics

/// The drag going on in one `ReorderableSections`, which the space it is shown in (`reorderArea`) draws and keeps
/// still: the item a finger holds, and once it moves along the page, where the finger is and the row of the layout
/// the item would go before. Locations are global: the rows of a `List` cannot see a space named around it.
@MainActor
public final class ReorderSession<SectionID: Hashable, ItemID: Hashable>: ObservableObject {

    public typealias Key = ReorderLayout<SectionID, ItemID>.Key

    /// An item being moved: where the finger is, the index of the row it would go before, and where the line showing
    /// that place is.
    public struct Drag: Equatable {
        public let item: ItemID
        public var location: CGPoint
        public var target: Int
        public var lineY: CGFloat
    }

    // MARK: - Published Properties
    /// The item a finger holds, before and while it moves it.
    @Published public private(set) var held: ItemID?
    @Published public private(set) var drag: Drag?
    /// Counted up each time a hold begins, for its haptic.
    @Published public private(set) var holds = 0
    /// The groups as the last move left them, until the groups shown follow it.
    @Published var moved: [ReorderSection<SectionID, ItemID>]?

    /// Where each row is laid out.
    var frames: [Key: CGRect] = [:]

    /// Where the finger of a hold was when it began.
    private var holdStart: CGPoint?

    // MARK: - Init
    public init() {}

    // MARK: - Methods
    public var isActive: Bool { held != nil }

    /// A finger held `item` long enough: it is lifted, to be moved.
    func hold(_ item: ItemID) {
        guard held != item else { return }
        held = item
        holdStart = nil
        holds += 1
    }

    /// The finger holding `item` is at `location`; once it moves along the page, the item moves with it.
    func holdMoved(_ item: ItemID, to location: CGPoint, in layout: ReorderLayout<SectionID, ItemID>) {
        guard held == item else { return }
        guard let start = holdStart else {
            holdStart = location
            return
        }
        guard drag != nil || abs(location.y - start.y) > DragReorder.moveThreshold else { return }
        let order = layout.rows.map(\.key)
        let target = DragReorder.target(at: location.y, in: order, frames: frames, moving: [.item(item)])
        drag = Drag(
            item: item,
            location: location,
            target: target,
            lineY: DragReorder.lineY(for: target, in: order, frames: frames)
        )
    }

    /// The finger holding an item lifted: the move it makes, or `nil` when it did not move or lands where it was.
    func holdEnded(in layout: ReorderLayout<SectionID, ItemID>) -> ReorderMove<SectionID, ItemID>? {
        defer { cancelled() }
        guard let drag, let source = layout.rows.firstIndex(where: { $0.key == .item(drag.item) }) else { return nil }
        return layout.move(from: source, to: drag.target)
    }

    /// The hold ended without the finger lifting (the system took the touch), or it was handled.
    func cancelled() {
        held = nil
        holdStart = nil
        drag = nil
    }
}
