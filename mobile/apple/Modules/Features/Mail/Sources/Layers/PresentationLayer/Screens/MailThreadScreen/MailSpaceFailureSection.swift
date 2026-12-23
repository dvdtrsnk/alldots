import CoreKit
import DesignSystem
import SwiftUI

/// The section of a sheet that says why what it asked the server for did not go through.
struct MailSpaceFailureSection: View {

    // MARK: - Dependencies
    let failure: MailSpaceFailure

    // MARK: - Body
    var body: some View {
        Section {
            Label { Text(verbatim: failure.message) } icon: {
                Image(systemName: "exclamationmark.triangle").foregroundStyle(.orange)
            }
            .font(.footnote)
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier(MailIdentifiers.spaceFailure)
        }
    }
}
