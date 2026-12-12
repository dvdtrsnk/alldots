import SwiftUI

/// The switch at the top of an event's sheet between its Podrobnosti and its page, drawn as the new item sheet's
/// switch between an event and a task.
struct EventSheetSwitch: View {

    // MARK: - Dependencies
    @Binding var page: EventSheetPage

    // MARK: - Body
    var body: some View {
        Picker(selection: $page) {
            Text("eventSheet.details").tag(EventSheetPage.details)
            Text("eventSheet.page").tag(EventSheetPage.page)
        } label: {
            Text("eventSheet.switch")
        }
        .pickerStyle(.segmented)
        .labelsHidden()
        // As wide as the new item sheet's switch.
        .frame(width: 230)
        .accessibilityIdentifier(AppIdentifiers.eventSheetSwitch)
    }
}
