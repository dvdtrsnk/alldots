@preconcurrency internal import SharedSDK

// MARK: - Mapping of the table
extension SharedCollectionScreenModel {

    static func table(_ table: SharedSDK.CollectionTable) -> CollectionTable {
        CollectionTable(
            titleKey: table.titleKey,
            titleName: table.titleName,
            columns: table.columns.map(column),
            cells: Dictionary(uniqueKeysWithValues: table.rows.map { row in
                (row.itemId, Dictionary(uniqueKeysWithValues: row.cells.map { ($0.propertyKey, cell($0)) }))
            }),
            pictures: Dictionary(uniqueKeysWithValues: table.rows.compactMap { row in
                row.picture.map { (row.itemId, ItemPicture($0)) }
            }),
            sort: table.sort.map { ColumnSort(propertyKey: $0.propertyKey, isDescending: $0.descending) },
            locks: Dictionary(uniqueKeysWithValues: table.rows.compactMap { row in
                row.calendarLock.map { (row.itemId, EventLock($0)) }
            }),
            sharedRecords: Dictionary(uniqueKeysWithValues: table.rows.compactMap { row in
                row.sharedRecord.map { (row.itemId, CoreKit.SharedRecord($0)) }
            })
        )
    }

    static func column(_ column: SharedSDK.CollectionColumn) -> CollectionColumn {
        CollectionColumn(
            propertyKey: column.propertyKey,
            name: column.name,
            kind: FieldKind(column.kind),
            options: column.options.map(FieldOption.init),
            isSystem: column.system,
            isEditable: column.editable,
            isSortable: column.sortable
        )
    }

    static func cell(_ cell: SharedSDK.CollectionCell) -> CollectionCell {
        CollectionCell(
            content: FieldContent(cell.content),
            isEditable: cell.editable,
            origin: cell.origin.map(ValueOrigin.init)
        )
    }

    static func tableAction(_ action: CollectionAction.Table) -> any SharedSDK.CollectionAction {
        switch action {
        case .show: SharedSDK.CollectionActionTableShow.shared
        case .subprojects(.close): SharedSDK.CollectionActionTableSubprojectsClose.shared
        case .subprojects(.leave): SharedSDK.CollectionActionTableSubprojectsLeave.shared
        case .sort(let sort):
            SharedSDK.CollectionActionTableSort(
                propertyKey: sort?.propertyKey,
                descending: sort?.isDescending ?? false
            )
        case .setText(let ids, let key, let text, let shown):
            SharedSDK.CollectionActionTableSetText(itemIds: ids, propertyKey: key, text: text, shown: shown)
        case .setNumber(let ids, let key, let number):
            SharedSDK.CollectionActionTableSetNumber(
                itemIds: ids,
                propertyKey: key,
                number: number.map { KotlinDouble(double: $0) }
            )
        case .setFlag(let ids, let key, let isOn):
            SharedSDK.CollectionActionTableSetFlag(itemIds: ids, propertyKey: key, on: isOn)
        case .setChoices(let ids, let key, let keys):
            SharedSDK.CollectionActionTableSetChoices(itemIds: ids, propertyKey: key, keys: keys)
        case .changeChoices(let ids, let key, let added, let removed):
            SharedSDK.CollectionActionTableChangeChoices(
                itemIds: ids,
                propertyKey: key,
                added: added,
                removed: removed
            )
        case .delete(let ids): SharedSDK.CollectionActionTableDelete(itemIds: ids)
        }
    }
}
