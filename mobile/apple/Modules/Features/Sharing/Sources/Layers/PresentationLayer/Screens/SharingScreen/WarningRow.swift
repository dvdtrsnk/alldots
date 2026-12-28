import SwiftUI

/// A row that says something went wrong, with a warning sign.
struct WarningRow: View {

    // MARK: - Dependencies
    let text: Text
    let identifier: String

    // MARK: - Body
    var body: some View {
        Label {
            text
        } icon: {
            Image(systemName: "exclamationmark.triangle").foregroundStyle(.orange)
        }
        .accessibilityIdentifier(identifier)
    }
}
