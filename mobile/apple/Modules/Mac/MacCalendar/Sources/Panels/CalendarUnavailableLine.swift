import MacKit
import SwiftUI

/// Names the shared projects whose entries are left out because they could not be read.
struct CalendarUnavailableLine: View {

    // MARK: - Dependencies
    let names: [String]

    // MARK: - Body
    var body: some View {
        Label {
            Text("calendar.spaces.unavailable \(names.formatted(.list(type: .and)))", bundle: .module)
        } icon: {
            Image(systemName: "exclamationmark.triangle")
        }
        .font(MacTypography.caption)
        .foregroundStyle(.secondary)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier(MacCalendarIdentifiers.unavailableProjects)
    }
}
