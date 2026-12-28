import CoreKit
import SwiftUI

/// The member's switch for the events of the space that are synced with their calendar: whether the changes other
/// members make to such an event are written to that calendar. An owner and an editor have it, a viewer does not.
struct SpaceCalendarWriteThroughSection: View {

    // MARK: - Dependencies
    @ObservedObject var viewModel: SpaceSettingsViewModel

    // MARK: - Body
    var body: some View {
        Section {
            Toggle(
                isOn: Binding(get: { viewModel.state.writeThrough }, set: { viewModel.setWriteThrough($0) })
            ) {
                Text("spaceSettings.writeThrough", bundle: .module)
            }
            .accessibilityIdentifier(SpacesIdentifiers.settingsWriteThrough)
        } footer: {
            Text("spaceSettings.writeThrough.footer", bundle: .module)
        }
    }
}
