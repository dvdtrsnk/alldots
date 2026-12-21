import CoreKit
import SwiftUI

// MARK: - Share
extension ItemDetailsState {

    /// Whether the event can move into a space: it is a personal event on a writable calendar of an internet account
    /// and the person writes to a space.
    var offersShare: Bool {
        kind == .event && sharing.canShare && !inSpace && !sharing.spaces.isEmpty
    }
}

// MARK: - Section
extension ItemDetailsScreen {

    /// The way to the sheet that moves the event into a space.
    var shareSection: some View {
        Section {
            Button { showingShare = true } label: {
                rowLabel("details.share", symbol: "person.2.fill", tint: .teal)
            }
            .listRowButton()
            .accessibilityIdentifier(TasksIdentifiers.detailsShare)
        }
    }
}
