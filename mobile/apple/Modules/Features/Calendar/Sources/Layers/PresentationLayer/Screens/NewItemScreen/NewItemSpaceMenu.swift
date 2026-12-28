import CoreKit
import SwiftUI

/// The space of a new task as a menu: the person's own tasks or one of the spaces they may add to.
struct NewItemSpaceMenu: View {

    @Binding var spaceId: String
    let spaces: [NewItemSpace]

    var body: some View {
        Picker(selection: $spaceId) {
            Text(NewItemOptions.name(of: nil)).tag("")
            ForEach(spaces, id: \.id) { Text(NewItemOptions.name(of: $0)).tag($0.id) }
        } label: {
            Text("newItem.space", tableName: "Sheets", bundle: .module)
        }
        .pickerStyle(.menu)
        .labelsHidden()
        .tint(.secondary)
        .accessibilityIdentifier(CalendarSheetIdentifiers.newItemSpace)
    }
}
