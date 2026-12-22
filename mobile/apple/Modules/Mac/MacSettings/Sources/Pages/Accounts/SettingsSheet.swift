import MacKit
import SwiftUI

/// A sheet of the settings with fields: its title on top, the rows, what went wrong, and the buttons at the bottom.
struct SettingsSheet<Rows: View, Buttons: View>: View {

    // MARK: - Dependencies
    let title: Text
    var failure: String?
    /// Whether a request runs, whose spinner shows beside the buttons.
    var isWorking = false
    @ViewBuilder let rows: Rows
    @ViewBuilder let buttons: Buttons

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            title
                .font(.system(size: 15, weight: .semibold))
                .padding(.horizontal, 20)
                .padding(.top, 18)
                .accessibilityAddTraits(.isHeader)
            Form { rows }
                .formStyle(.grouped)
                .scrollContentBackground(.hidden)
                .scrollDisabled(true)
                .fixedSize(horizontal: false, vertical: true)
            if let failure {
                SettingsNotice(title: Text(verbatim: failure))
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 20)
                    .padding(.bottom, 14)
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier(MacSettingsIdentifiers.addFailure)
            }
            HStack(spacing: 8) {
                if isWorking { ProgressView().controlSize(.small) }
                Spacer()
                buttons
            }
            .padding(.horizontal, 20)
            .padding(.bottom, 18)
        }
        .font(MacTypography.body)
        .frame(width: 440)
    }
}
