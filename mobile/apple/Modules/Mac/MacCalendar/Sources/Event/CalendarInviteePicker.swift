import AppKit
import CoreKit
import MacKit
import SwiftUI

/// Whom to invite: people found by name, address or number, or a typed address, picked one after another and then
/// invited together.
struct CalendarInviteePicker: View {

    // MARK: - Dependencies
    let invitesByMail: Bool
    let confirm: ([Invitee], String?) -> Void
    @Environment(\.screenModels)
    private var models

    // MARK: - Body
    var body: some View {
        if let models {
            CalendarInviteeList(model: models.makeInviteePicker(invitesByMail: invitesByMail), confirm: confirm)
        }
    }
}

private struct CalendarInviteeList: View {

    // MARK: - Dependencies
    @StateObject private var store: ScreenStore<InviteePickerState, InviteePickerAction, InviteePickerEffect>
    let confirm: ([Invitee], String?) -> Void
    @FocusState private var isSearching: Bool

    // MARK: - Init
    init(
        model: @autoclosure @escaping () -> any InviteePickerScreenModel,
        confirm: @escaping ([Invitee], String?) -> Void
    ) {
        _store = StateObject(wrappedValue: ScreenStore(model()))
        self.confirm = confirm
    }

    private var state: InviteePickerState { store.state }

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            TextField(text: Binding(get: { state.query }, set: { store.send(.search($0)) })) {
                Text("invitees.search", bundle: .module)
            }
            .textFieldStyle(.plain)
            .focused($isSearching)
            .macInitialFocus($isSearching)
            .onSubmit { state.rows.first { $0.address != nil && !$0.picked }.map(choose) }
            .padding(10)
            .accessibilityIdentifier(MacCalendarIdentifiers.inviteeSearch)
            Divider()
            if !state.picked.isEmpty {
                picked
                Divider()
            }
            results.frame(height: 190)
            Divider()
            footer
        }
        .observing(store) { effect in
            switch effect {
            case .confirmed(let invitees, let mailboxId): confirm(invitees, mailboxId)
            }
        }
    }
}

// MARK: - Subviews
private extension CalendarInviteeList {

    var picked: some View {
        VStack(alignment: .leading, spacing: 2) {
            ForEach(state.picked, id: \.address) { invitee in
                HStack(spacing: 6) {
                    Text(verbatim: invitee.name ?? invitee.address).lineLimit(1).help(invitee.address)
                    Spacer(minLength: 4)
                    if invitee.canChooseSave {
                        Toggle(isOn: Binding(
                            get: { invitee.savesToPeople },
                            set: { store.send(.setSaveToPeople(address: invitee.address, save: $0)) }
                        )) {
                            Text("invitees.saveToPeople", bundle: .module)
                        }
                        .controlSize(.small)
                    }
                    Button { store.send(.toggle(address: invitee.address)) } label: { Image(systemName: "xmark") }
                        .buttonStyle(.plain)
                        .font(.system(size: 9, weight: .bold))
                        .foregroundStyle(.secondary)
                        .macHelp(Text("details.invitees.remove", bundle: .module))
                }
                .frame(height: 22)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
    }

    @ViewBuilder var results: some View {
        switch state.phase {
        case .idle: hint("invitees.hint")
        case .searching: MacStatusView(.loading)
        case .failed(let failure): MacStatusView(.failure(failure) { store.send(.retry) })
        case .ready where state.rows.isEmpty: hint("invitees.empty")
        case .ready:
            ScrollView {
                LazyVStack(spacing: 0) {
                    ForEach(Array(state.rows.enumerated()), id: \.offset) { _, row in rowView(row) }
                }
                .padding(5)
            }
        }
    }

    func hint(_ key: LocalizedStringKey) -> some View {
        Text(key, bundle: .module)
            .foregroundStyle(.secondary)
            .multilineTextAlignment(.center)
            .padding(16)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    func rowView(_ row: InviteeRow) -> some View {
        Button { choose(row) } label: {
            HStack(spacing: 8) {
                VStack(alignment: .leading, spacing: 0) {
                    Text(verbatim: row.name ?? row.address ?? row.phone ?? "").lineLimit(1)
                    Text(verbatim: subtitle(row)).font(MacTypography.caption).foregroundStyle(.secondary).lineLimit(1)
                }
                Spacer(minLength: 0)
                if row.picked { Image(systemName: "checkmark").foregroundStyle(.secondary) }
                if row.address == nil { Image(systemName: "message").foregroundStyle(.secondary) }
            }
            .padding(.horizontal, 8)
            .frame(height: 38)
            .macRow()
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(row.picked ? .isSelected : [])
    }

    func subtitle(_ row: InviteeRow) -> String {
        switch row.kind {
        case .personAddress: return row.address ?? ""
        case .newAddress: return String(localized: "invitees.newAddress", bundle: .module)
        case .message:
            let words = String(localized: "invitees.noAddress", bundle: .module)
            return row.phone.map { "\($0) · \(words)" } ?? words
        }
    }

    /// Someone without an address can only be written to in Messages.
    func choose(_ row: InviteeRow) {
        if let address = row.address {
            store.send(.toggle(address: address))
        } else if let phone = row.phone, let service = NSSharingService(named: .composeMessage) {
            service.recipients = [phone]
            service.perform(withItems: [""])
        }
    }

    var footer: some View {
        HStack(spacing: 8) {
            if state.noMailbox {
                Text("invitees.noMailbox", bundle: .module)
                    .font(MacTypography.caption).foregroundStyle(.secondary).lineLimit(3)
            } else if state.mailboxes.count > 1 {
                Picker(selection: Binding(
                    get: { state.mailboxId }, set: { $0.map { store.send(.selectMailbox($0)) } }
                )) {
                    // Nothing is sent before one is chosen, so an empty choice says what to choose.
                    if state.mailboxId == nil { Text("invitees.mailbox", bundle: .module).tag(String?.none) }
                    ForEach(state.mailboxes) { Text(verbatim: $0.address).tag(String?.some($0.id)) }
                } label: {
                    Text("invitees.mailbox", bundle: .module)
                }
                .labelsHidden()
                .macHelp(Text("invitees.mailbox", bundle: .module))
            }
            Spacer(minLength: 0)
            if let notice = state.notice {
                Text(verbatim: FailureKind?.some(notice).macMessage)
                    .font(MacTypography.caption).foregroundStyle(.red).lineLimit(2)
            }
            Button { store.send(.confirm) } label: { Text("invitees.confirm", bundle: .module) }
                .buttonStyle(.macPrimary)
                .disabled(!state.canConfirm || state.saving)
                .accessibilityIdentifier(MacCalendarIdentifiers.inviteeConfirm)
        }
        .padding(10)
    }
}
