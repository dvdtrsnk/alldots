import CoreKit
import SwiftUI

/// A project that is not shared: the person to invite and their role.
struct SharingStartForm: View {

    // MARK: - Dependencies
    @ObservedObject var viewModel: SharingViewModel

    // MARK: - Body
    var body: some View {
        SharingForm(isWorking: viewModel.state.working) {
            if viewModel.state.isPartOfShared {
                PartOfSharedRow(projectName: viewModel.state.projectName)
            }
            if viewModel.state.failedTransfer == .share {
                SharingFailedSection(viewModel: viewModel, direction: .share)
            }
            Section {
                Text(verbatim: viewModel.state.projectName).font(.headline)
            }
            // What was typed stays with the view model and comes back with the form.
            if viewModel.offersNewTry {
                Section {
                    InvitationFields(viewModel: viewModel)
                } footer: {
                    Text("sharing.invite.footer", bundle: .module)
                }
                Section {
                    Button { viewModel.continueToPreview() } label: {
                        BusyLabel(
                            title: Text("sharing.continue", bundle: .module),
                            isBusy: viewModel.isBusy(.continue)
                        )
                        .frame(maxWidth: .infinity)
                    }
                    .disabled(!viewModel.canSendInvitation)
                    .accessibilityIdentifier(SharingIdentifiers.continueButton)
                }
            }
        }
    }
}
