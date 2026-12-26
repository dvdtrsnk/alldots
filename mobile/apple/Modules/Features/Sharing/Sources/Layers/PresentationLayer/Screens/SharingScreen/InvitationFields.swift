import CoreKit
import DesignSystem
import SwiftUI

/// The address and the role of an invitation, with the line that says the address is none.
struct InvitationFields: View {

    // MARK: - Dependencies
    @ObservedObject var viewModel: SharingViewModel

    // MARK: - Body
    var body: some View {
        TextField(text: $viewModel.email) { Text("sharing.email", bundle: .module) }
            .textInput(.email)
            .textContentType(.emailAddress)
            .accessibilityIdentifier(SharingIdentifiers.email)
        if viewModel.state.invalidAddress != nil {
            Text("sharing.email.invalid", bundle: .module)
                .font(.footnote)
                .foregroundStyle(Theme.Colors.destructive)
                .accessibilityIdentifier(SharingIdentifiers.emailInvalid)
        }
        Picker(selection: $viewModel.role) {
            ForEach([SpaceRole.editor, .viewer], id: \.self) { role in
                Text(verbatim: role.title()).tag(role)
            }
        } label: {
            Text("sharing.role", bundle: .module)
        }
        .pickerStyle(.segmented)
        .accessibilityIdentifier(SharingIdentifiers.role)
    }
}
