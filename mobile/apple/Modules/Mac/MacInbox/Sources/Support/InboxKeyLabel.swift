import SwiftUI

/// The words of a button with the key that does the same.
struct InboxKeyLabel: View {

    // MARK: - Dependencies
    let title: String
    let key: String

    // MARK: - Body
    var body: some View {
        HStack(spacing: 6) {
            Text(verbatim: title)
            Text(verbatim: key).font(.system(size: 11, weight: .medium)).opacity(0.55).accessibilityHidden(true)
        }
        .fixedSize()
    }
}
