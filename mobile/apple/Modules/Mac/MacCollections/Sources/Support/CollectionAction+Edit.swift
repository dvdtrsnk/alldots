import CoreKit

// MARK: - Edits of an item
extension CollectionAction.Table {

    /// `edit` of one property, for the items `ids` of a table; nil for an edit a table does not write itself: a choice
    /// of a property, a link to a source or a relation, which go through the item's own screen model. What the person
    /// began to type over is the text of the item `edited`.
    init?(_ edit: ItemAction.Edit, itemIds ids: [String], on edited: String? = nil) {
        switch edit {
        case .setText(let key, let text, let shown):
            let typedOver = edited.flatMap { id in shown.map { [id: $0] } }
            self = .setText(itemIds: ids, propertyKey: key, text: text, shown: typedOver ?? [:])
        case .setNumber(let key, let number, _): self = .setNumber(itemIds: ids, propertyKey: key, number: number)
        case .setFlag(let key, let isOn): self = .setFlag(itemIds: ids, propertyKey: key, isOn: isOn)
        case .setChoices(let key, let keys, _): self = .setChoices(itemIds: ids, propertyKey: key, keys: keys)
        case .rename, .toggleChoice, .addChoice, .renameChoice, .recolorChoice, .removeChoice, .unlink, .relink,
             .addTarget, .removeTarget, .setMembers:
            return nil
        }
    }
}

extension ItemAction.Edit {

    /// The property a table writes with the edit; nil for an edit it does not write itself.
    var propertyKey: String? {
        switch self {
        case .setText(let key, _, _): key
        case .setNumber(let key, _, _): key
        case .setFlag(let key, _): key
        case .setChoices(let key, _, _): key
        case .rename, .toggleChoice, .addChoice, .renameChoice, .recolorChoice, .removeChoice, .unlink, .relink,
             .addTarget, .removeTarget, .setMembers:
            nil
        }
    }
}
