import SwiftUI

/// Groups of rows inside a `List` whose items the person can drag to another place, in the same group or another
/// one, as in Reminders: a touch and hold lifts the row, the rows under the finger move apart to show where it will
/// land, the list scrolls at its edges, and the row settles into the gap when it is let go. It is the system's own
/// drag to reorder of a `List`, over one run of rows in which each group's header is a row that does not move.
///
/// A move is handed to `onMove` as a `ReorderMove`. The rows show it at once and keep showing it until `sections`
/// change; when they have not changed a moment later (the move was refused), the rows go back to what `sections` say.
/// A move `canDrop` refuses is not handed on, and the row goes back.
public struct ReorderableSections<SectionID: Hashable, ItemID: Hashable, Header: View, Item: View, Placeholder: View>:
    View {

    // MARK: - Dependencies
    let sections: [ReorderSection<SectionID, ItemID>]
    let isEnabled: Bool
    let canMove: (ItemID) -> Bool
    let canDrop: (ReorderMove<SectionID, ItemID>) -> Bool
    let onMove: (ReorderMove<SectionID, ItemID>) -> Void
    let header: (SectionID) -> Header
    let item: (ItemID, SectionID) -> Item
    let placeholder: (SectionID) -> Placeholder

    // MARK: - State
    /// The groups as the last move left them, until `sections` follow it.
    @State private var moved: [ReorderSection<SectionID, ItemID>]?

    // MARK: - Init
    public init(
        sections: [ReorderSection<SectionID, ItemID>],
        isEnabled: Bool = true,
        canMove: @escaping (ItemID) -> Bool = { _ in true },
        canDrop: @escaping (ReorderMove<SectionID, ItemID>) -> Bool = { _ in true },
        onMove: @escaping (ReorderMove<SectionID, ItemID>) -> Void,
        @ViewBuilder header: @escaping (SectionID) -> Header,
        @ViewBuilder item: @escaping (ItemID, SectionID) -> Item,
        @ViewBuilder placeholder: @escaping (SectionID) -> Placeholder
    ) {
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
        let layout = ReorderLayout(sections: moved ?? sections)
        ForEach(layout.rows, id: \.key) { row in
            switch row {
            case .header(let section):
                header(section).moveDisabled(true)
            case .item(let id, let section):
                item(id, section).moveDisabled(!canMove(id))
            case .placeholder(let section):
                placeholder(section).moveDisabled(true)
            }
        }
        .onMove(perform: isEnabled ? { drop($0, $1, in: layout) } : nil)
        .onChange(of: sections) { _, _ in moved = nil }
        .task(id: moved) {
            guard moved != nil else { return }
            try? await Task.sleep(for: Self.settleDelay)
            if !Task.isCancelled { moved = nil }
        }
    }

    /// How long a move shows without `sections` following it before the rows go back.
    private static var settleDelay: Duration { .seconds(1) }

    private func drop(_ source: IndexSet, _ destination: Int, in layout: ReorderLayout<SectionID, ItemID>) {
        guard source.count == 1, let index = source.first,
              let move = layout.move(from: index, to: destination), canDrop(move) else { return }
        moved = layout.applying(move)
        onMove(move)
    }
}
