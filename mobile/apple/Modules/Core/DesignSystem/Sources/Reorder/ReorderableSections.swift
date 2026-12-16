import SwiftUI

/// Groups of rows whose items the person can move to another place, in the same group or another one, the way the
/// note editor moves its blocks (`DragReorder`): a touch and hold lifts the item, dragged along the page it stays in
/// its place faded while a copy follows the finger and a line shows where it goes, held near the top or bottom edge
/// the page scrolls, and the item moves where the line is when the finger lifts. Each group's header is a row that
/// does not move. This view shows the rows; the space they are shown in, usually their `List`, takes
/// `reorderArea(_:isEnabled:canMove:canDrop:onMove:lineInset:preview:)` with the same `session`, which takes the
/// hold there, so it outlives a row the list puts away once it scrolls out of sight.
///
/// The rows show a move at once and keep showing it until `sections` change; when they have not changed a moment
/// later (the move was refused), the rows go back to what `sections` say.
public struct ReorderableSections<SectionID: Hashable, ItemID: Hashable, Header: View, Item: View, Placeholder: View>:
    View {

    // MARK: - Dependencies
    @ObservedObject var session: ReorderSession<SectionID, ItemID>
    let sections: [ReorderSection<SectionID, ItemID>]
    let header: (SectionID) -> Header
    let item: (ItemID, SectionID) -> Item
    let placeholder: (SectionID) -> Placeholder

    // MARK: - Init
    public init(
        session: ReorderSession<SectionID, ItemID>,
        sections: [ReorderSection<SectionID, ItemID>],
        @ViewBuilder header: @escaping (SectionID) -> Header,
        @ViewBuilder item: @escaping (ItemID, SectionID) -> Item,
        @ViewBuilder placeholder: @escaping (SectionID) -> Placeholder
    ) {
        self.session = session
        self.sections = sections
        self.header = header
        self.item = item
        self.placeholder = placeholder
    }

    // MARK: - Body
    public var body: some View {
        ForEach(ReorderLayout(sections: session.moved ?? sections).rows, id: \.key) { row in
            switch row {
            case .header(let section):
                header(section).reorderFrame(row.key, in: .global)
            case .item(let id, let section):
                item(id, section)
                    .reorderFrame(row.key, in: .global)
                    .reorderLift(isHeld: session.held == id, isMoved: session.drag?.item == id)
                    .reorderNestTarget(session.drag?.onto == id)
            case .placeholder(let section):
                placeholder(section).reorderFrame(row.key, in: .global)
            }
        }
        .onChange(of: sections, initial: true) { _, sections in
            session.sections = sections
            session.moved = nil
        }
        .task(id: session.moved) {
            guard session.moved != nil else { return }
            try? await Task.sleep(for: Self.settleDelay)
            if !Task.isCancelled { session.moved = nil }
        }
    }

    /// How long a move shows without `sections` following it before the rows go back.
    private static var settleDelay: Duration { .seconds(1) }
}
