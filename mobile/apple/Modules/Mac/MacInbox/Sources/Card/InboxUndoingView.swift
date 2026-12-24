import MacKit
import SwiftUI

/// Tells that the last decision is being taken back.
struct InboxUndoingView: View {

    // MARK: - Body
    var body: some View {
        MacFloatingBar {
            ProgressView().controlSize(.small)
            Text("inbox.undoing", bundle: .module)
        }
        .accessibilityElement(children: .combine)
    }
}
