import CoreKit
import DesignSystem
import SwiftUI

/// The line under the title of a health record another member shares: whose it is, and that only they change it.
struct SharedRecordLine: View {

    // MARK: - Dependencies
    let record: SharedRecord

    // MARK: - Body
    var body: some View {
        Label { Text(verbatim: Self.text(record)) } icon: { Image(systemName: "person.2") }
            .font(.footnote)
            .foregroundStyle(Theme.Colors.secondaryText)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, Theme.Spacing.medium)
            .padding(.vertical, Theme.Spacing.small)
            .background(.bar)
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier(CollectionsIdentifiers.sharedRecordLine)
    }

    static func text(_ record: SharedRecord, bundle: Bundle = .module) -> String {
        guard let owner = record.displayName else {
            return String(localized: "record.sharedBy.unnamed", bundle: bundle)
        }
        return String(format: String(localized: "record.sharedBy %@", bundle: bundle), locale: .current, owner)
    }
}
