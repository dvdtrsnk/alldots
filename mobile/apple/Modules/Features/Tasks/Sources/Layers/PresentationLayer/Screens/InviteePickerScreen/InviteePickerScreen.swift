import CoreKit
import DesignSystem
import SwiftUI

/// Add Invitees: searches People by name, e-mail address or phone number as the person types, lists each address of
/// a person as its own row, and takes a typed address. The picked invitees stay above the results until Add. Someone
/// without an address can be sent the event in Messages, where the device can send messages. An event that invites by
/// mail from several mailboxes asks which one to send from.
struct InviteePickerScreen: View {

    // MARK: - Dependencies
    @StateObject private var viewModel: InviteePickerViewModel
    /// The text a message about the event says.
    let message: String

    // MARK: - State
    @Environment(\.dismiss)
    private var dismiss
    @State private var query = ""
    @State private var draft: MessageDraft?

    // MARK: - Init
    init(viewModel: @autoclosure @escaping () -> InviteePickerViewModel, message: String) {
        _viewModel = StateObject(wrappedValue: viewModel())
        self.message = message
    }

    // MARK: - Body
    var body: some View {
        NavigationStack {
            List {
                if state.noMailbox { noMailboxSection }
                if !state.mailboxes.isEmpty { mailboxSection }
                if !state.picked.isEmpty { pickedSection }
                resultsSection
            }
            .groupedListStyle()
            .searchable(text: $query, prompt: Text("invitees.search", bundle: .module))
            .onChange(of: query) { _, text in viewModel.send(.search(text)) }
            .navigationTitle(Text("details.invitees.add", bundle: .module))
            .inlineNavigationTitle()
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button { dismiss() } label: { Text("invitees.cancel", bundle: .module) }
                        .accessibilityIdentifier(TasksIdentifiers.inviteesCancel)
                }
                ToolbarItem(placement: .confirmationAction) {
                    if state.saving {
                        ProgressView()
                    } else {
                        Button { viewModel.send(.confirm) } label: { Text("invitees.confirm", bundle: .module) }
                            .disabled(!state.canConfirm)
                            .accessibilityIdentifier(TasksIdentifiers.inviteesConfirm)
                    }
                }
            }
        }
        .messageComposer(draft: $draft)
        .alert(
            Text("tasks.notice.title", bundle: .module),
            isPresented: noticeShown,
            actions: {
                Button(role: .cancel) { viewModel.send(.dismissNotice) } label: {
                    Text("tasks.notice.ok", bundle: .module)
                }
            },
            message: { Text(FailureKind.message(for: state.notice)) }
        )
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(TasksIdentifiers.inviteesScreen)
        .task { await viewModel.observe() }
    }
}

// MARK: - Subviews
private extension InviteePickerScreen {

    var state: InviteePickerState { viewModel.state }

    var mailboxSection: some View {
        Section {
            Picker(selection: mailboxSelection) {
                ForEach(state.mailboxes) { mailbox in
                    VStack(alignment: .leading, spacing: 2) {
                        Text(mailbox.name)
                        Text(mailbox.address).font(.footnote).foregroundStyle(Theme.Colors.secondaryText)
                    }
                    .tag(String?.some(mailbox.id))
                }
            } label: {
                Text("invitees.mailbox", bundle: .module)
            }
            .pickerStyle(.inline)
            .labelsHidden()
        } header: {
            Text("invitees.mailbox", bundle: .module)
        }
        .accessibilityIdentifier(TasksIdentifiers.inviteesMailboxes)
    }

    var noMailboxSection: some View {
        Section {
            Label {
                Text("invitees.noMailbox", bundle: .module)
            } icon: {
                Image(systemName: "envelope.badge.shield.half.filled")
            }
            .font(.footnote)
            .foregroundStyle(Theme.Colors.secondaryText)
        }
        .accessibilityIdentifier(TasksIdentifiers.inviteesNoMailbox)
    }

    var pickedSection: some View {
        Section {
            ForEach(state.picked, id: \.address) { invitee in
                VStack(alignment: .leading, spacing: 4) {
                    HStack {
                        AttendeeRow(name: invitee.name, address: invitee.address, status: .needsAction)
                        Button { viewModel.send(.toggle(address: invitee.address)) } label: {
                            Image(systemName: "minus.circle").foregroundStyle(Theme.Colors.destructive)
                        }
                        .buttonStyle(.borderless)
                        .accessibilityLabel(Text("details.invitees.remove", bundle: .module))
                    }
                    if invitee.canChooseSave {
                        Toggle(isOn: saveBinding(invitee)) { Text("invitees.saveToPeople", bundle: .module) }
                            .font(.footnote)
                            .accessibilityIdentifier(TasksIdentifiers.inviteesSavePrefix + invitee.address)
                    } else if invitee.savesToPeople {
                        Text("invitees.savesToPeople", bundle: .module)
                            .font(.footnote)
                            .foregroundStyle(Theme.Colors.secondaryText)
                    }
                }
                .accessibilityIdentifier(TasksIdentifiers.inviteesPickedPrefix + invitee.address)
            }
        } header: {
            Text("invitees.picked", bundle: .module)
        }
    }

    @ViewBuilder var resultsSection: some View {
        switch state.phase {
        case .idle:
            Section { EmptyView() } footer: { Text("invitees.hint", bundle: .module) }
        case .searching:
            Section { ProgressView().frame(maxWidth: .infinity) }
        case .failed(let failure):
            Section {
                StatusView(.failure(
                    message: Text(FailureKind.message(for: failure)),
                    retry: { viewModel.send(.retry) }
                ))
            }
        case .ready where state.rows.isEmpty:
            Section { Text("invitees.empty", bundle: .module).foregroundStyle(Theme.Colors.secondaryText) }
        case .ready:
            Section {
                ForEach(Array(state.rows.enumerated()), id: \.element.rowKey) { index, row in
                    rowView(row)
                        .accessibilityIdentifier(TasksIdentifiers.inviteesRowPrefix + String(index))
                }
            }
        }
    }

    @ViewBuilder
    func rowView(_ row: InviteeRow) -> some View {
        if let address = row.address {
            Button { viewModel.send(.toggle(address: address)) } label: {
                HStack {
                    label(row)
                    Spacer()
                    if row.picked { Image(systemName: "checkmark").foregroundStyle(Theme.Colors.accent) }
                }
            }
            .accessibilityAddTraits(row.picked ? .isSelected : [])
            .listRowButton()
        } else {
            VStack(alignment: .leading, spacing: 4) {
                label(row)
                if MessageDraft.canSend {
                    Button { draft = MessageDraft(recipient: row.phone, body: message) } label: {
                        Label {
                            Text("invitees.sendLink", bundle: .module)
                        } icon: {
                            Image(systemName: "message")
                        }
                    }
                    .buttonStyle(.borderless)
                    .accessibilityIdentifier(TasksIdentifiers.inviteesSendLink)
                }
            }
        }
    }

    func label(_ row: InviteeRow) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(InviteeFormatting.title(row)).foregroundStyle(Color.primary)
            Text(InviteeFormatting.subtitle(row)).font(.footnote).foregroundStyle(Theme.Colors.secondaryText)
        }
    }
}

// MARK: - Private
private extension InviteePickerScreen {

    var noticeShown: Binding<Bool> {
        Binding(get: { viewModel.state.notice != nil }, set: { if !$0 { viewModel.send(.dismissNotice) } })
    }

    var mailboxSelection: Binding<String?> {
        Binding(get: { viewModel.state.mailboxId }, set: { if let id = $0 { viewModel.send(.selectMailbox(id)) } })
    }

    func saveBinding(_ invitee: PickedInvitee) -> Binding<Bool> {
        Binding(
            get: { invitee.savesToPeople },
            set: { viewModel.send(.setSaveToPeople(address: invitee.address, save: $0)) }
        )
    }
}

// MARK: - Row identity
private extension InviteeRow {

    var rowKey: String { InviteeFormatting.rowId(self) }
}

// MARK: - Preview
#Preview {
    InviteePickerScreen(
        viewModel: InviteePickerViewModel(
            model: ScriptedInviteePickerScreenModel(state: InviteePickerState(
                query: "eva",
                phase: .ready,
                rows: [
                    InviteeRow(kind: .personAddress, name: "Eva Malá", address: "eva@work.test", personId: "p1"),
                    InviteeRow(kind: .personAddress, name: "Eva Malá", address: "eva@home.test", personId: "p1"),
                    InviteeRow(kind: .message, name: "Eva Zlatá", address: nil, phone: "+420 601 123 456")
                ],
                picked: [PickedInvitee(address: "eva@work.test", name: "Eva Malá", personId: "p1")],
                canConfirm: true
            )),
            onConfirm: { _, _ in }
        ),
        message: "Invitation: Schůzka s klientem"
    )
}
