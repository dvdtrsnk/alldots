import SwiftUI

/// The first row of a form about a subproject of a shared project.
struct PartOfSharedRow: View {

    // MARK: - Dependencies
    let projectName: String

    // MARK: - Body
    var body: some View {
        Section {
            Text("sharing.partOf \(projectName)", bundle: .module)
                .accessibilityIdentifier(SharingIdentifiers.partOf)
        }
    }
}
