import SwiftUI

/// The person's switch for other members' changes of events synced with their calendar.
struct SharingCalendarSwitch: View {

    // MARK: - Dependencies
    @ObservedObject var viewModel: SharingViewModel

    // MARK: - Body
    var body: some View {
        Section {
            Toggle(
                isOn: Binding(
                    get: { viewModel.state.calendarWriteThrough == true },
                    set: { viewModel.setCalendarWriteThrough($0) }
                )
            ) {
                Text("sharing.calendar", bundle: .module)
            }
            .accessibilityIdentifier(SharingIdentifiers.calendar)
        } footer: {
            Text("sharing.calendar.footer", bundle: .module)
        }
    }
}
