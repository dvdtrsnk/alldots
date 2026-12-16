import SwiftUI

/// Moving rows by holding and dragging them, the way the note editor moves its blocks: the row a finger holds lifts,
/// once the finger moves along the page the row stays in its place faded while a copy of it follows the finger, and a
/// line shows where it goes when the finger lifts. Held near the top or bottom edge of the page the finger scrolls it,
/// so the row reaches places that were not on screen (`holdAndDrag`). Rows report where they are laid out with
/// `reorderFrame(_:in:)`.
public enum DragReorder {

    /// How far along the page a holding finger moves before the row moves with it.
    public static let moveThreshold: CGFloat = 8

    /// The index in `order` before which rows dropped with the finger at `top` go: before the first row that is not
    /// being moved and whose middle is below the finger, or at the end. Rows without a frame are not on screen and are
    /// passed over.
    public static func target<ID: Hashable>(
        at top: CGFloat,
        in order: [ID],
        frames: [ID: CGRect],
        moving: Set<ID>
    ) -> Int {
        for (index, id) in order.enumerated() where !moving.contains(id) {
            if let frame = frames[id], frame.midY > top { return index }
        }
        return order.count
    }

    /// Where the line showing a drop before `target` is: halfway between the row before it and the row at it, at the
    /// top of the row at it when the row before is not on screen, or under the last row.
    public static func lineY<ID: Hashable>(for target: Int, in order: [ID], frames: [ID: CGRect]) -> CGFloat {
        let above = order.indices.contains(target - 1) ? frames[order[target - 1]] : nil
        let below = order.indices.contains(target) ? frames[order[target]] : nil
        if let above, let below { return (above.maxY + below.minY) / 2 }
        if let below { return below.minY }
        return (above ?? order.last.flatMap { frames[$0] })?.maxY ?? 0
    }
}

/// Where each row that can be dragged among is laid out, by its id.
public struct ReorderFramesKey<ID: Hashable>: PreferenceKey {

    public static var defaultValue: [ID: CGRect] { [:] }

    public static func reduce(value: inout [ID: CGRect], nextValue: () -> [ID: CGRect]) {
        value.merge(nextValue()) { _, new in new }
    }
}

// MARK: - Drag to reorder
extension View {

    /// Reports where this row, `id`, is laid out in the coordinate space named `space`.
    public func reorderFrame<ID: Hashable>(_ id: ID, in space: String) -> some View {
        reorderFrame(id, in: .named(space))
    }

    /// Reports where this row, `id`, is laid out in `space`.
    public func reorderFrame<ID: Hashable>(_ id: ID, in space: some CoordinateSpaceProtocol) -> some View {
        background {
            GeometryReader { proxy in
                Color.clear.preference(key: ReorderFramesKey<ID>.self, value: [id: proxy.frame(in: space)])
            }
        }
    }

    /// A row a finger holds lifts a little with a shadow; once it is moved away it stays in its place faded.
    public func reorderLift(isHeld: Bool, isMoved: Bool) -> some View {
        let isLifted = isHeld && !isMoved
        return scaleEffect(isLifted ? 1.02 : 1)
            .shadow(color: .black.opacity(isHeld ? 0.15 : 0), radius: 10, y: 4)
            .opacity(isMoved ? 0.3 : 1)
            .animation(.snappy(duration: 0.2), value: isHeld)
    }

    /// The row a dragged one would go under when the finger lifts is marked.
    public func reorderNestTarget(_ isTarget: Bool) -> some View {
        background {
            RoundedRectangle(cornerRadius: 12)
                .fill(Theme.Colors.accent.opacity(isTarget ? 0.15 : 0))
                .strokeBorder(Theme.Colors.accent.opacity(isTarget ? 1 : 0), lineWidth: 2)
                .animation(.snappy(duration: 0.2), value: isTarget)
        }
    }

    /// A soft tap when a hold lifts a row (`holds` counts them) and a tick each time the place it would go to
    /// changes.
    public func reorderFeedback(holds: Int, target: some Equatable) -> some View {
        sensoryFeedback(.impact(flexibility: .soft), trigger: holds)
            .sensoryFeedback(.selection, trigger: target)
    }
}
