import DesignSystem
import SwiftUI

/// Says which shared spaces the calendar or the list leaves out because they could not be read; the rest of the
/// calendar is shown as it is.
struct CalendarSpacesNotice: View {

    // MARK: - Dependencies
    let spaces: [String]

    // MARK: - Body
    var body: some View {
        Label {
            Text(
                String(
                    format: String(localized: "calendar.spaces.unavailable", bundle: .module),
                    locale: .current,
                    spaces.formatted(.list(type: .and))
                )
            )
            .font(.footnote)
        } icon: {
            Image(systemName: "exclamationmark.triangle")
        }
        .foregroundStyle(Theme.Colors.secondaryText)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, Theme.Spacing.medium)
        .padding(.vertical, Theme.Spacing.small)
        .background(.bar)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier(CalendarIdentifiers.spacesNotice)
    }
}

// MARK: - Preview
#Preview("Two spaces") {
    CalendarSpacesNotice(spaces: ["Family", "Team"])
}
