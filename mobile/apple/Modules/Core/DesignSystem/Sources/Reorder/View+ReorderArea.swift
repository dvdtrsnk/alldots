import SwiftUI

// MARK: - Reorder area
extension View {

    /// The space `ReorderableSections` with `session` are shown in, usually their `List`. A touch and hold on one of
    /// their items lifts it unless `isEnabled` is off or `canMove` refuses it; the space measures their rows, keeps
    /// the page from scrolling under the finger (it scrolls only while the finger is held near its top or bottom
    /// edge), draws the item under the finger (`preview`) and the line showing where it goes, inset by `lineInset` on
    /// both sides and further on the leading side by `lineIndent` of the item the line is above, and hands the move to
    /// `onMove` when the finger lifts. Held over the middle of an item that `canNest` lets the dragged one go under,
    /// that item is marked instead of a line and the move goes under it (`ReorderMove.onto`). A move `canDrop`
    /// refuses is not handed on, and the item stays where it was.
    public func reorderArea<SectionID: Hashable, ItemID: Hashable, Preview: View>(
        _ session: ReorderSession<SectionID, ItemID>,
        isEnabled: Bool = true,
        canMove: @escaping (ItemID) -> Bool = { _ in true },
        canNest: @escaping (ItemID, ItemID) -> Bool = { _, _ in false },
        canDrop: @escaping (ReorderMove<SectionID, ItemID>) -> Bool = { _ in true },
        onMove: @escaping (ReorderMove<SectionID, ItemID>) -> Void,
        lineInset: CGFloat = Theme.Spacing.medium,
        lineIndent: @escaping (ItemID) -> CGFloat = { _ in 0 },
        @ViewBuilder preview: @escaping (ItemID) -> Preview
    ) -> some View {
        modifier(ReorderArea(
            session: session,
            isEnabled: isEnabled,
            canMove: canMove,
            canNest: canNest,
            canDrop: canDrop,
            onMove: onMove,
            lineInset: lineInset,
            lineIndent: lineIndent,
            preview: preview
        ))
    }
}

/// What `reorderArea` adds to the space the rows are shown in.
private struct ReorderArea<SectionID: Hashable, ItemID: Hashable, Preview: View>: ViewModifier {

    @ObservedObject var session: ReorderSession<SectionID, ItemID>
    let isEnabled: Bool
    let canMove: (ItemID) -> Bool
    let canNest: (ItemID, ItemID) -> Bool
    let canDrop: (ReorderMove<SectionID, ItemID>) -> Bool
    let onMove: (ReorderMove<SectionID, ItemID>) -> Void
    let lineInset: CGFloat
    let lineIndent: (ItemID) -> CGFloat
    let preview: (ItemID) -> Preview

    func body(content: Content) -> some View {
        content
            .onPreferenceChange(ReorderFramesKey<ReorderSession<SectionID, ItemID>.Key>.self) { frames in
                MainActor.assumeIsolated { session.frames = frames }
            }
            .holdAndDrag(
                in: .global,
                isEnabled: isEnabled,
                began: { session.pressed() },
                RowGestureActions(
                    changed: { session.pressMoved(to: $0.location, canNest: canNest, canMove: canMove) },
                    ended: { drop() },
                    cancelled: { session.cancelled() }
                )
            )
            .scrollDisabled(session.isActive)
            .reorderFeedback(holds: session.holds, target: session.drag?.spot)
            .overlay(alignment: .topLeading) {
                if let drag = session.drag {
                    // The session measures globally; the overlay draws where it is on the screen.
                    GeometryReader { proxy in
                        let frame = proxy.frame(in: .global)
                        let height = session.frames[.item(drag.item)]?.height ?? 44
                        if drag.onto == nil {
                            ReorderDropLine(
                                top: drag.lineY - frame.minY,
                                leading: lineInset + indent(before: drag.target),
                                trailing: lineInset
                            )
                        }
                        ReorderDragPreview(width: frame.width) { preview(drag.item) }
                            .offset(y: drag.location.y - frame.minY - height / 2)
                    }
                }
            }
    }

    /// How far the line before the row at `target` is indented: as the item there says, or not at all.
    private func indent(before target: Int) -> CGFloat {
        let rows = session.layout.rows
        guard rows.indices.contains(target), case .item(let item, _) = rows[target] else { return 0 }
        return lineIndent(item)
    }

    private func drop() {
        let layout = session.layout
        guard let move = session.pressEnded(), canDrop(move) else { return }
        session.moved = layout.applying(move)
        onMove(move)
    }
}
