import CoreKit
import SwiftUI

/// "Before you share the project": what the others would see, or why the project cannot be shared. Nothing is sent
/// until the button at the end.
struct SharingPreviewForm: View {

    // MARK: - Dependencies
    @ObservedObject var viewModel: SharingViewModel

    // MARK: - Body
    var body: some View {
        SharingForm(isWorking: viewModel.state.working) {
            if let blocked = viewModel.state.blocked {
                Section {
                    Text(verbatim: blocked.message())
                        .accessibilityIdentifier(SharingIdentifiers.blocked)
                    SharingBlockedEvents(events: viewModel.state.blockedEvents) { viewModel.open($0) }
                }
            } else if let contents = viewModel.state.contents {
                ForEach(SharingContentsText().sections(contents)) { section in
                    part(section)
                }
                if viewModel.state.calendarWriteThrough != nil {
                    SharingCalendarSwitch(viewModel: viewModel)
                }
                confirm
            }
        }
    }
}

// MARK: - Subviews
private extension SharingPreviewForm {

    func part(_ section: SharingContentsText.Section) -> some View {
        Section {
            Text(verbatim: section.text)
                .accessibilityIdentifier(SharingIdentifiers.contentsPrefix + section.kind.rawValue)
        } header: {
            if let header = section.header { Text(verbatim: header) }
        } footer: {
            if !section.footer.isEmpty { Text(verbatim: section.footer.joined(separator: "\n")) }
        }
    }

    var confirm: some View {
        Section {
            ForEach(viewModel.state.invitees, id: \.email) { invitee in
                LabeledContent {
                    Text(verbatim: invitee.role.title())
                } label: {
                    Text(verbatim: invitee.email)
                }
            }
            Button { viewModel.confirmSharing() } label: {
                BusyLabel(title: Text("sharing.confirm", bundle: .module), isBusy: viewModel.isBusy(.confirm))
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .accessibilityIdentifier(SharingIdentifiers.confirm)
        }
    }
}
