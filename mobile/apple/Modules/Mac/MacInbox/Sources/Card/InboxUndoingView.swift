import MacKit
import SwiftUI

/// Tells that the last decision is being taken back.
struct InboxUndoingView: View {

    // MARK: - Body
    var body: some View {
        HStack(spacing: 8) {
            ProgressView().controlSize(.small)
            Text("inbox.undoing", bundle: .module)
        }
        .font(MacTypography.body)
        .padding(.horizontal, 12)
        .frame(minHeight: 36)
        .inboxFloating()
        .accessibilityElement(children: .combine)
    }
}
