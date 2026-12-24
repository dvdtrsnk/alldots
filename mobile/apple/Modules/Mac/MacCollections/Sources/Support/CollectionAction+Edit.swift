import CoreKit

// MARK: - Edits of an item
extension CollectionAction.Table {

    /// `edit` of one property, for the items `ids` of a table; nil for an edit a table does not write itself: a choice
    /// of a property, a link to a source or a relation, which go through the item's own screen model.
    init?(_ edit: ItemAction.Edit, itemIds ids: [String]) {
        switch edit {
        case .setText(let key, let text): self = .setText(itemIds: ids, propertyKey: key, text: text)
        case .setNumber(let key, let number): self = .setNumber(itemIds: ids, propertyKey: key, number: number)
        case .setFlag(let key, let isOn): self = .setFlag(itemIds: ids, propertyKey: key, isOn: isOn)
        case .setChoices(let key, let keys): self = .setChoices(itemIds: ids, propertyKey: key, keys: keys)
        case .rename, .toggleChoice, .addChoice, .renameChoice, .recolorChoice, .removeChoice, .unlink, .relink,
             .addTarget, .removeTarget, .setMembers:
            return nil
        }
    }
}
