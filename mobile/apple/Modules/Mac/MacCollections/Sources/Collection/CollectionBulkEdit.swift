import CoreKit

// MARK: - Several items at once
extension CollectionTable {

    /// The writes of a multi-select of several items that add `added` and take `removed` away, each item keeping the
    /// other choices it holds. Items that end up with the same choices share a write.
    func choices(
        adding added: Set<String>,
        removing removed: Set<String>,
        of propertyKey: String,
        for ids: [String]
    ) -> [CollectionAction.Table] {
        guard let column = columns.first(where: { $0.propertyKey == propertyKey }) else { return [] }
        var groups: [(keys: [String], ids: [String])] = []
        for id in ids {
            let held = Set(heldKeys(of: propertyKey, in: id))
            let wanted = held.union(added).subtracting(removed)
            guard wanted != held else { continue }
            let known = column.options.map(\.key)
            let keys = known.filter(wanted.contains) + wanted.subtracting(known).sorted()
            if let index = groups.firstIndex(where: { $0.keys == keys }) {
                groups[index].ids.append(id)
            } else {
                groups.append((keys, [id]))
            }
        }
        return groups.map { .setChoices(itemIds: $0.ids, propertyKey: propertyKey, keys: $0.keys) }
    }

    func heldKeys(of propertyKey: String, in id: String) -> [String] {
        if case .choices(let options)? = cells[id]?[propertyKey]?.content { options.map(\.key) } else { [] }
    }
}

// MARK: - Sections
extension CollectionState {

    /// The property whose values the sections stand for: the select or the multi-select that has every section's key
    /// among its choices. Nil when the sections are days, letters or none.
    var sectionPropertyKey: String? {
        let keys = Set(sections.filter { $0.kind == .option }.map(\.key))
        guard !keys.isEmpty else { return nil }
        return table?.columns.first { column in
            let isTagged = sectionsMovable && column.kind == .multiSelect
            return (isTagged || column.kind == .select) && column.isEditable
                && keys.isSubset(of: column.options.map(\.key))
        }?.propertyKey
    }
}
