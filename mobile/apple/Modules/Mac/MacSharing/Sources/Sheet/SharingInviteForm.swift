import CoreKit
import MacKit
import SwiftUI

/// The first step: the address of the person to invite and their role.
struct SharingInviteForm: View {

    // MARK: - Dependencies
    @ObservedObject var session: SharingSession
    let open: (BlockingEvent) -> Void

    // MARK: - State
    @FocusState private var isAddressFocused: Bool

    // MARK: - Body
    var body: some View {
        let state = session.state
        Form {
            if state.failedTransfer == .share {
                Section { SharingFailedRows(direction: .share, state: state, open: open) }
            }
            if state.isPartOfShared {
                Section { SharingPartOfShared(name: state.projectName) }
            }
            // While events stand in the way there is nothing to fill in; what was typed stays with the session.
            if !state.hasEventsInTheWay {
                Section {
                    SharingAddressFields(session: session, isFocused: $isAddressFocused)
                        .macInitialFocus($isAddressFocused)
                } footer: {
                    Text("sharing.account", bundle: .module)
                        .font(MacTypography.caption)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .formStyle(.grouped)
    }
}

/// The address, the role and what is wrong with the address; the sheet's invitation of another person has them too.
struct SharingAddressFields: View {

    // MARK: - Dependencies
    @ObservedObject var session: SharingSession
    var isFocused: FocusState<Bool>.Binding
    var submit: () -> Void = {}

    // MARK: - Body
    var body: some View {
        TextField(text: $session.address) { Text("sharing.email", bundle: .module) }
            .textContentType(.emailAddress)
            .autocorrectionDisabled()
            .focused(isFocused)
            .onSubmit(submit)
            .accessibilityIdentifier(MacSharingIdentifiers.email)
        if let address = session.state.invalidAddress {
            Text(String(
                format: String(localized: "sharing.invalidAddress", bundle: .module), locale: .current, address
            ))
                .foregroundStyle(.red)
                .fixedSize(horizontal: false, vertical: true)
        }
        LabeledContent {
            Picker(selection: $session.role) {
                Text("sharing.role.editor", bundle: .module).tag(SpaceRole.editor)
                Text("sharing.role.viewer", bundle: .module).tag(SpaceRole.viewer)
            } label: {
                Text("sharing.role", bundle: .module)
            }
            .macSegments(.regular)
            .accessibilityIdentifier(MacSharingIdentifiers.role)
        } label: {
            Text("sharing.role", bundle: .module)
        }
    }
}

/// A warning in a row.
struct SharingNotice: View {

    // MARK: - Dependencies
    private let text: Text

    // MARK: - Init
    init(_ text: Text) { self.text = text }

    // MARK: - Body
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange).accessibilityHidden(true)
            text.fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier(MacSharingIdentifiers.notice)
    }
}

/// Says which shared project the asked one is a part of.
struct SharingPartOfShared: View {

    // MARK: - Dependencies
    let name: String

    // MARK: - Body
    var body: some View {
        Text(String(format: String(localized: "sharing.part", bundle: .module), locale: .current, name))
            .fixedSize(horizontal: false, vertical: true)
    }
}
