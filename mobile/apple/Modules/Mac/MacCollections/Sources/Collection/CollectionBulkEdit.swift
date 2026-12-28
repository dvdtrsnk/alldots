import CoreKit

// MARK: - Several items at once
extension CollectionTable {

    func heldKeys(of propertyKey: String, in id: String) -> [String] {
        if case .choices(let options)? = cells[id]?[propertyKey]?.content { options.map(\.key) } else { [] }
    }

    /// The write that gives the items `ids` the choices `keys` of a multi-select as they were changed on `edited`: each
    /// item gains and loses what changed there and keeps its other choices. Nil for any other property.
    func changing(_ propertyKey: String, to keys: [String], on edited: String, for ids: [String])
        -> CollectionAction.Table? {
        guard columns.contains(where: { $0.propertyKey == propertyKey && $0.kind == .multiSelect }) else { return nil }
        let held = heldKeys(of: propertyKey, in: edited)
        return .changeChoices(
            itemIds: ids,
            propertyKey: propertyKey,
            added: keys.filter { !held.contains($0) },
            removed: held.filter { !keys.contains($0) }
        )
    }
}

// MARK: - Rights
extension CollectionState {

    /// The loaded row `id`.
    func row(_ id: String) -> CollectionRow? {
        for section in sections {
            if let row = section.rows.first(where: { $0.id == id }) { return row }
            if let node = section.tree.first(where: { $0.id == id }) { return node.row }
        }
        return nil
    }

    /// Whether a new item is offered on a page of the tenant `spaceId`. A new health record of a shared project
    /// waits for a question this page does not ask.
    func offersCreation(in spaceId: String?) -> Bool {
        canCreate && (spaceId == nil || header?.key != "healthRecords")
    }

    /// Whether deleting `ids` is offered: not for a single item the person can only read and cannot leave.
    func offersDeletion(_ ids: [String]) -> Bool {
        guard ids.count == 1, let row = row(ids[0]) else { return true }
        return !row.readOnly || row.isShared
    }

    /// Those of `ids` whose property `propertyKey` the person may change; one that is not loaded counts as theirs.
    func editable(_ ids: [String], _ propertyKey: String) -> [String] {
        ids.filter { id in
            table?.cells[id]?[propertyKey]?.isEditable ?? (row(id)?.mayEdit(propertyKey) != false)
        }
    }
}
