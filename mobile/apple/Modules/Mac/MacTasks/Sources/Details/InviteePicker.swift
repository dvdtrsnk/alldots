import AppKit
import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// Invites people to an event: searches People by name, address or phone number as the person types, lists each address
/// of a person on its own, and takes a typed address. The picked ones stay above the results until they are added.
/// Someone without an address can be sent the event in Messages. An event that invites by mail from several mailboxes
/// asks which one to send from.
struct InviteePicker: View {

    // MARK: - Dependencies
    @StateObject private var store: InviteePickerStore
    /// The text a message about the event says.
    let message: String
    let cancel: () -> Void
    let confirm: ([Invitee], String?) -> Void

    // MARK: - State
    @State private var query = ""
    @State private var isFocused = true
    @State private var cursor: String?

    // MARK: - Init
    init(
        models: any ScreenModelFactory,
        invitesByMail: Bool,
        message: String,
        cancel: @escaping () -> Void,
        confirm: @escaping ([Invitee], String?) -> Void
    ) {
        _store = StateObject(wrappedValue: ScreenStore(models.makeInviteePicker(invitesByMail: invitesByMail)))
        self.message = message
        self.cancel = cancel
        self.confirm = confirm
    }

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            field
            Divider()
            if state.noMailbox {
                hint("invitees.noMailbox").accessibilityIdentifier(MacTasksIdentifiers.inviteesNoMailbox)
                Divider()
            }
            if !state.picked.isEmpty {
                picked
                Divider()
            }
            results
            Divider()
            footer
        }
        .onChange(of: query) { _, text in
            store.send(.search(text))
            cursor = nil
        }
        .observing(store) { effect in
            switch effect {
            case .confirmed(let invitees, let mailboxId): confirm(invitees, mailboxId)
            }
        }
        // Closing it would end the save, and nobody would be invited.
        .interactiveDismissDisabled(state.saving)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacTasksIdentifiers.invitees)
    }
}

// MARK: - Subviews
private extension InviteePicker {

    var state: InviteePickerState { store.state }

    var field: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 12))
                .foregroundStyle(.tertiary)
                .accessibilityHidden(true)
            WritingField(
                text: $query,
                placeholder: String(localized: "invitees.search", bundle: .module),
                isFocused: $isFocused,
                keys: .init(onReturn: pickCurrent, onCommandReturn: { store.send(.confirm) }, onArrow: move),
                identifier: MacTasksIdentifiers.inviteesSearch
            )
        }
        .padding(.horizontal, 12)
        .frame(height: 36)
    }

    var picked: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text("invitees.picked", bundle: .module)
                .font(MacTypography.groupHeader)
                .foregroundStyle(.secondary)
                .padding(.top, 8)
            ForEach(state.picked, id: \.address) { invitee in
                HStack(spacing: 6) {
                    AttendeeRow(name: invitee.name, address: invitee.address, status: .needsAction)
                    if invitee.canChooseSave {
                        Toggle(isOn: Binding(
                            get: { invitee.savesToPeople },
                            set: { store.send(.setSaveToPeople(address: invitee.address, save: $0)) }
                        )) { Text("invitees.saveToPeople", bundle: .module).font(MacTypography.caption) }
                            .toggleStyle(.checkbox)
                            .accessibilityIdentifier(MacTasksIdentifiers.inviteesSavePrefix + invitee.address)
                    } else if invitee.savesToPeople {
                        Text("invitees.savesToPeople", bundle: .module)
                            .font(MacTypography.caption)
                            .foregroundStyle(.secondary)
                    }
                    Button { store.send(.toggle(address: invitee.address)) } label: { Image(systemName: "xmark") }
                        .buttonStyle(.macIcon)
                        .macHelp(Text("details.invitees.remove", bundle: .module))
                }
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier(MacTasksIdentifiers.inviteesPickedPrefix + invitee.address)
            }
        }
        .padding(.horizontal, 14)
        .padding(.bottom, 6)
    }

    @ViewBuilder var results: some View {
        switch state.phase {
        case .idle: hint("invitees.hint")
        case .searching where state.rows.isEmpty: MacStatusView(.loading).frame(height: 90)
        case .failed(let failure):
            MacStatusView(.failure(failure) { store.send(.retry) }).frame(height: 170)
        case .ready where state.rows.isEmpty: hint("invitees.empty")
        case .ready, .searching:
            ScrollView {
                VStack(spacing: 1) {
                    ForEach(Array(state.rows.enumerated()), id: \.element.key) { index, row in
                        rowView(row, identifier: MacTasksIdentifiers.inviteesRowPrefix + String(index))
                    }
                }
                .padding(6)
            }
            .frame(height: min(CGFloat(state.rows.count) * 41 + 11, 260))
        }
    }

    @ViewBuilder
    func rowView(_ row: InviteeRow, identifier: String) -> some View {
        if let address = row.address {
            PopoverRow(
                isPicked: row.picked,
                isHighlighted: cursor == row.key,
                identifier: identifier,
                action: { store.send(.toggle(address: address)) },
                label: { label(row) }
            )
        } else {
            HStack {
                label(row)
                Spacer(minLength: 8)
                if let messages = MessagesInvitation.service {
                    Button {
                        messages.recipients = [row.phone].compactMap { $0 }
                        messages.perform(withItems: [message])
                    } label: {
                        Image(systemName: "message")
                    }
                    .buttonStyle(.macIcon)
                    .macHelp(Text("invitees.sendLink", bundle: .module))
                    .accessibilityIdentifier(MacTasksIdentifiers.inviteesSendLink)
                }
            }
            .padding(.horizontal, 8)
            .frame(minHeight: 40)
        }
    }

    func label(_ row: InviteeRow) -> some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(verbatim: InviteeFormatting.title(row)).lineLimit(1)
            Text(verbatim: InviteeFormatting.subtitle(row))
                .font(MacTypography.caption)
                .foregroundStyle(.secondary)
                .lineLimit(1)
        }
        .padding(.vertical, 4)
    }

    var footer: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let notice = state.notice {
                HintText(text: Text(verbatim: Optional(notice).macMessage).foregroundStyle(Theme.Colors.destructive))
            }
            // What the button still waits for.
            if !state.picked.isEmpty, !state.mailboxes.isEmpty, state.mailboxId == nil {
                HintText(text: Text("invitees.mailbox.missing", bundle: .module))
            }
            HStack(spacing: 8) {
                if !state.mailboxes.isEmpty { mailboxes }
                Spacer(minLength: 0)
                Button(action: cancel) { Text("invitees.cancel", bundle: .module) }
                    .buttonStyle(.macQuiet)
                    .disabled(state.saving)
                    .accessibilityIdentifier(MacTasksIdentifiers.inviteesCancel)
                Button { store.send(.confirm) } label: { Text("invitees.confirm", bundle: .module) }
                    .buttonStyle(.macPrimary)
                    .disabled(!state.canConfirm || state.saving)
                    .accessibilityIdentifier(MacTasksIdentifiers.inviteesConfirm)
            }
        }
        .padding(10)
    }

    var mailboxes: some View {
        Picker(selection: Binding(
            get: { state.mailboxId },
            set: { if let id = $0 { store.send(.selectMailbox(id)) } }
        )) {
            if state.mailboxId == nil { Text("invitees.mailbox", bundle: .module).tag(String?.none) }
            ForEach(state.mailboxes) { mailbox in Text(verbatim: mailbox.address).tag(String?.some(mailbox.id)) }
        } label: {
            Text("invitees.mailbox", bundle: .module)
        }
        .labelsHidden()
        .controlSize(.small)
        .widthCapped(170)
        .help(Text("invitees.mailbox", bundle: .module))
        .accessibilityIdentifier(MacTasksIdentifiers.inviteesMailboxes)
    }

    func hint(_ key: LocalizedStringKey) -> some View {
        HintText(text: Text(key, bundle: .module)).padding(14)
    }
}

// MARK: - Keys
private extension InviteePicker {

    /// The rows the arrows move over: those that can be picked.
    var pickable: [InviteeRow] { state.rows.filter { $0.address != nil } }

    func move(_ step: Int) -> Bool {
        let rows = pickable
        guard !rows.isEmpty else { return true }
        let index = rows.firstIndex { $0.key == cursor }
        cursor = rows[index.map { min(max($0 + step, 0), rows.count - 1) } ?? (step > 0 ? 0 : rows.count - 1)].key
        return true
    }

    /// Return picks the row the arrows are on, or the first one found that is not picked, and adds what is picked once
    /// nothing is typed any more. While the answer to what is typed is on its way, it does nothing: the rows are still
    /// those of an earlier text.
    func pickCurrent() {
        if query.isEmpty, state.canConfirm { return store.send(.confirm) }
        guard state.phase == .ready, state.query == query else { return }
        let row = pickable.first { $0.key == cursor } ?? pickable.first { !$0.picked }
        guard let address = row?.address else { return }
        store.send(.toggle(address: address))
        query = ""
    }
}

// MARK: - Row identity
private extension InviteeRow {

    var key: String { InviteeFormatting.rowId(self) }
}

/// Sends the event to someone without an address through Messages.
private enum MessagesInvitation {

    /// Nil on a Mac that cannot send messages.
    @MainActor static var service: NSSharingService? {
        let service = NSSharingService(named: .composeMessage)
        return service?.canPerform(withItems: [""]) == true ? service : nil
    }
}
