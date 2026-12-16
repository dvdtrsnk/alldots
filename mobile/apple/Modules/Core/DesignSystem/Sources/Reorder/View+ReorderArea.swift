import SwiftUI

// MARK: - Reorder area
extension View {

    /// The space `ReorderableSections` with `session` are shown in, usually their `List`: it measures their rows,
    /// keeps the page from scrolling while an item is held, and draws the item under the finger (`preview`) and the
    /// line showing where it goes, inset by `lineInset` on both sides.
    public func reorderArea<SectionID: Hashable, ItemID: Hashable, Preview: View>(
        _ session: ReorderSession<SectionID, ItemID>,
        lineInset: CGFloat = Theme.Spacing.medium,
        @ViewBuilder preview: @escaping (ItemID) -> Preview
    ) -> some View {
        modifier(ReorderArea(session: session, lineInset: lineInset, preview: preview))
    }
}

/// What `reorderArea(_:lineInset:preview:)` adds to the space the rows are shown in.
private struct ReorderArea<SectionID: Hashable, ItemID: Hashable, Preview: View>: ViewModifier {

    @ObservedObject var session: ReorderSession<SectionID, ItemID>
    let lineInset: CGFloat
    let preview: (ItemID) -> Preview

    func body(content: Content) -> some View {
        content
            .onPreferenceChange(ReorderFramesKey<ReorderSession<SectionID, ItemID>.Key>.self) { frames in
                MainActor.assumeIsolated { session.frames = frames }
            }
            .scrollDisabled(session.isActive)
            .reorderFeedback(holds: session.holds, target: session.drag?.target)
            .overlay(alignment: .topLeading) {
                if let drag = session.drag {
                    // The session measures globally; the overlay draws where it is on the screen.
                    GeometryReader { proxy in
                        let frame = proxy.frame(in: .global)
                        let height = session.frames[.item(drag.item)]?.height ?? 44
                        ReorderDropLine(top: drag.lineY - frame.minY, leading: lineInset, trailing: lineInset)
                        ReorderDragPreview(width: frame.width) { preview(drag.item) }
                            .offset(y: drag.location.y - frame.minY - height / 2)
                    }
                }
            }
    }
}
