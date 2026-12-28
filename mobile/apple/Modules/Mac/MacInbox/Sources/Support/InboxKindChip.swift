import MacKit
import SwiftUI

/// What the detail shows: the kind of a card, or how far a captured item is.
struct InboxKindChip: View {

    // MARK: - Dependencies
    let symbol: String
    let title: String
    let tint: Color

    // MARK: - Body
    var body: some View {
        HStack(spacing: 5) {
            Image(systemName: symbol).foregroundStyle(tint).accessibilityHidden(true)
            Text(verbatim: title)
        }
        .fontWeight(.semibold)
        .macChip(tint: tint)
        .fixedSize()
    }
}
