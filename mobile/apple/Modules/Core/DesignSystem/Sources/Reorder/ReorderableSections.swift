import SwiftUI

/// Groups of rows whose items the person can move to another place, in the same group or another one, the way the
/// note editor moves its blocks (`DragReorder`): a touch and hold lifts the item, dragged along the page it stays in
/// its place faded while a copy follows the finger and a line shows where it goes, and it moves there when the finger
/// lifts. Each group's header is a row that does not move. The space the groups are shown in, usually their `List`,
/// takes `reorderArea(_:lineInset:preview:)` with the same `session`, which draws the copy and the line and keeps the
/// page still.
///
/// A move is handed to `onMove` as a `ReorderMove`. The rows show it at once and keep showing it until `sections`
/// change; when they have not changed a moment later (the move was refused), the rows go back to what `sections` say.
/// A move `canDrop` refuses is not handed on, and the item stays where it was.
public struct ReorderableSections<SectionID: Hashable, ItemID: Hashable, Header: View, Item: View, Placeholder: View>:
    View {

    // MARK: - Dependencies
    @ObservedObject var session: ReorderSession<SectionID, ItemID>
    let sections: [ReorderSection<SectionID, ItemID>]
    let isEnabled: Bool
    let canMove: (ItemID) -> Bool
    let canDrop: (ReorderMove<SectionID, ItemID>) -> Bool
    let onMove: (ReorderMove<SectionID, ItemID>) -> Void
    let header: (SectionID) -> Header
    let item: (ItemID, SectionID) -> Item
    let placeholder: (SectionID) -> Placeholder

    // MARK: - Init
    public init(
        session: ReorderSession<SectionID, ItemID>,
        sections: [ReorderSection<SectionID, ItemID>],
        isEnabled: Bool = true,
        canMove: @escaping (ItemID) -> Bool = { _ in true },
        canDrop: @escaping (ReorderMove<SectionID, ItemID>) -> Bool = { _ in true },
        onMove: @escaping (ReorderMove<SectionID, ItemID>) -> Void,
        @ViewBuilder header: @escaping (SectionID) -> Header,
        @ViewBuilder item: @escaping (ItemID, SectionID) -> Item,
        @ViewBuilder placeholder: @escaping (SectionID) -> Placeholder
    ) {
        self.session = session
        self.sections = sections
        self.isEnabled = isEnabled
        self.canMove = canMove
        self.canDrop = canDrop
        self.onMove = onMove
        self.header = header
        self.item = item
        self.placeholder = placeholder
    }

    // MARK: - Body
    public var body: some View {
        let layout = ReorderLayout(sections: session.moved ?? sections)
        ForEach(layout.rows, id: \.key) { row in
            switch row {
            case .header(let section):
                header(section).reorderFrame(row.key, in: .global)
            case .item(let id, let section):
                movable(id, in: section, layout: layout)
            case .placeholder(let section):
                placeholder(section).reorderFrame(row.key, in: .global)
            }
        }
        .onChange(of: sections) { _, _ in session.moved = nil }
        .task(id: session.moved) {
            guard session.moved != nil else { return }
            try? await Task.sleep(for: Self.settleDelay)
            if !Task.isCancelled { session.moved = nil }
        }
    }
}

// MARK: - Subviews
private extension ReorderableSections {

    /// How long a move shows without `sections` following it before the rows go back.
    static var settleDelay: Duration { .seconds(1) }

    func movable(_ id: ItemID, in section: SectionID, layout: ReorderLayout<SectionID, ItemID>) -> some View {
        item(id, section)
            .reorderFrame(ReorderLayout<SectionID, ItemID>.Key.item(id), in: .global)
            .reorderLift(isHeld: session.held == id, isMoved: session.drag?.item == id)
            // The whole width of the row takes the hold, not only where it has content.
            .contentShape(Rectangle())
            .holdAndDrag(
                in: .global,
                isEnabled: isEnabled && canMove(id),
                began: { session.hold(id) },
                RowGestureActions(
                    changed: { session.holdMoved(id, to: $0.location, in: layout) },
                    ended: { drop(session.holdEnded(in: layout), in: layout) },
                    cancelled: { session.cancelled() }
                )
            )
    }

    func drop(_ move: ReorderMove<SectionID, ItemID>?, in layout: ReorderLayout<SectionID, ItemID>) {
        guard let move, canDrop(move) else { return }
        session.moved = layout.applying(move)
        onMove(move)
    }
}
