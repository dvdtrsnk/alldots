import DesignSystem
import SwiftUI

/// The last line of a list of projects when some of the shared ones could not be loaded: it names them.
struct UnavailableProjectsRow: View {

    // MARK: - Dependencies
    let names: [String]

    // MARK: - Body
    var body: some View {
        Label {
            Text("collection.unavailableProjects \(names.formatted(.list(type: .and)))", bundle: .module)
        } icon: {
            Image(systemName: "exclamationmark.triangle")
        }
        .font(.footnote)
        .foregroundStyle(Theme.Colors.secondaryText)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier(CollectionsIdentifiers.unavailableProjects)
    }
}

// MARK: - Preview
#Preview {
    UnavailableProjectsRow(names: ["Cottage", "Garden"])
        .padding()
}
