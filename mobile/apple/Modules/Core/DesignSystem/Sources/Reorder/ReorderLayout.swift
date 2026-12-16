import Foundation

/// One group of a list whose items can be dragged: its id, the ids of its items in the order they show, and whether
/// it shows a placeholder row while it holds no item.
public struct ReorderSection<SectionID: Hashable, ItemID: Hashable>: Equatable {

    public let id: SectionID
    public var items: [ItemID]
    public let showsPlaceholder: Bool

    public init(id: SectionID, items: [ItemID], showsPlaceholder: Bool = false) {
        self.id = id
        self.items = items
        self.showsPlaceholder = showsPlaceholder
    }
}

/// Where a dragged item was put: into the group `destination`, right after the item `after` and right before the
/// item `before` of that group (`nil` at its start or end), and under the item `onto` when it was dropped onto one.
public struct ReorderMove<SectionID: Hashable, ItemID: Hashable>: Equatable {

    public let item: ItemID
    public let from: SectionID
    public let destination: SectionID
    public let after: ItemID?
    public let before: ItemID?
    public let onto: ItemID?

    public init(
        item: ItemID,
        from: SectionID,
        destination: SectionID,
        after: ItemID?,
        before: ItemID?,
        onto: ItemID? = nil
    ) {
        self.item = item
        self.from = from
        self.destination = destination
        self.after = after
        self.before = before
        self.onto = onto
    }
}

/// The groups of a reorderable list as one run of rows, the form a drag works on: each group's header, then its
/// items, or its placeholder while it holds none. It reads a drop on that run back as a move.
public struct ReorderLayout<SectionID: Hashable, ItemID: Hashable> {

    /// One row of the run.
    public enum Row: Hashable {
        case header(SectionID)
        case item(ItemID, section: SectionID)
        case placeholder(SectionID)

        /// The identity of the row in the list; an item keeps it across groups, so a move animates as one.
        public var key: Key {
            switch self {
            case .header(let section): .header(section)
            case .item(let item, _): .item(item)
            case .placeholder(let section): .placeholder(section)
            }
        }
    }

    public enum Key: Hashable {
        case header(SectionID)
        case item(ItemID)
        case placeholder(SectionID)
    }

    public let sections: [ReorderSection<SectionID, ItemID>]
    public let rows: [Row]

    public init(sections: [ReorderSection<SectionID, ItemID>]) {
        self.sections = sections
        rows = sections.flatMap { section -> [Row] in
            let items = section.items.map { Row.item($0, section: section.id) }
            let showsPlaceholder = section.items.isEmpty && section.showsPlaceholder
            let placeholder = showsPlaceholder ? [Row.placeholder(section.id)] : []
            return [.header(section.id)] + items + placeholder
        }
    }

    /// The move a drop makes of the row at `source` to before the row at `destination`, both indices of the rows
    /// before the drag, or `nil` when the row is no item or lands where it was. A drop above the first header goes
    /// to the start of the first group.
    public func move(from source: Int, to destination: Int) -> ReorderMove<SectionID, ItemID>? {
        guard rows.indices.contains(source), case .item(let item, let from) = rows[source] else { return nil }
        var moved = rows
        moved.move(fromOffsets: IndexSet(integer: source), toOffset: destination)
        guard let index = moved.firstIndex(of: rows[source]) else { return nil }
        let head = moved[..<index].lastIndex { if case .header = $0 { true } else { false } }
        guard let destination = head.map({ section(of: moved[$0]) }) ?? sections.first?.id else { return nil }
        let after = head.flatMap { index - 1 > $0 ? itemId(moved[index - 1]) : nil }
        let next = moved.indices.contains(index + 1) ? itemId(moved[index + 1]) : nil
        // Above every header the next row is the first header, so the item goes before the first group's first item.
        let before = head == nil ? sections.first?.items.first { $0 != item } : next
        let result = ReorderMove(item: item, from: from, destination: destination, after: after, before: before)
        return result == stay(item, in: from) ? nil : result
    }

    /// The move a drop of `item` onto the item `target` makes: into the group of `target`, right after it, or `nil`
    /// when either is not laid out.
    public func nest(_ item: ItemID, onto target: ItemID) -> ReorderMove<SectionID, ItemID>? {
        guard let from = sections.first(where: { $0.items.contains(item) })?.id,
              let section = sections.first(where: { $0.items.contains(target) }) else { return nil }
        let items = section.items.filter { $0 != item }
        let before = items.firstIndex(of: target).flatMap { items.indices.contains($0 + 1) ? items[$0 + 1] : nil }
        return ReorderMove(item: item, from: from, destination: section.id, after: target, before: before, onto: target)
    }

    /// The groups as they show once `move` is made.
    public func applying(_ move: ReorderMove<SectionID, ItemID>) -> [ReorderSection<SectionID, ItemID>] {
        sections.map { section in
            var section = section
            section.items.removeAll { $0 == move.item }
            guard section.id == move.destination else { return section }
            let index = move.after.flatMap { section.items.firstIndex(of: $0).map { $0 + 1 } }
                ?? move.before.flatMap { section.items.firstIndex(of: $0) }
                ?? section.items.count
            section.items.insert(move.item, at: index)
            return section
        }
    }

    // MARK: - Private

    /// The move that leaves `item` where it is.
    private func stay(_ item: ItemID, in section: SectionID) -> ReorderMove<SectionID, ItemID>? {
        guard let items = sections.first(where: { $0.id == section })?.items,
              let index = items.firstIndex(of: item) else { return nil }
        let after = index > 0 ? items[index - 1] : nil
        let before = index + 1 < items.count ? items[index + 1] : nil
        return ReorderMove(item: item, from: section, destination: section, after: after, before: before)
    }

    private func section(of row: Row) -> SectionID {
        switch row {
        case .header(let section), .placeholder(let section), .item(_, let section): section
        }
    }

    private func itemId(_ row: Row) -> ItemID? {
        if case .item(let item, _) = row { item } else { nil }
    }
}
