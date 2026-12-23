import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The recipients of one header as capsules with the field that adds another. Return, Tab or a comma takes what is
/// typed, the arrows pick one of the people suggested under the field, and Backspace in an empty field takes the last
/// recipient off.
struct MailRecipientRow: View {

    // MARK: - Dependencies
    let title: LocalizedStringKey
    let field: MailRecipientField
    let identifier: String
    @ObservedObject var composition: MailComposition
    @FocusState.Binding var focus: MailComposeFocus?
    /// Room kept free at the trailing edge of the first line.
    let trailing: CGFloat
    /// Goes on to the next field.
    let next: () -> Void

    // MARK: - State
    /// The suggestion the arrows are on.
    @State private var picked: Int?

    // MARK: - Body
    var body: some View {
        MailComposeLabel(title) {
            MailFlow(spacing: 5, lineSpacing: 5, stretchesLast: true) {
                ForEach(recipients) { person in capsule(person) }
                input
            }
            .padding(.vertical, 6)
            .padding(.trailing, trailing)
        }
        .contentShape(.rect)
        .onTapGesture { focus = .recipients(field) }
        .overlay(alignment: .topLeading) {
            if isActive && !suggestions.isEmpty {
                GeometryReader { proxy in list.offset(x: 66, y: proxy.size.height + 2) }
            }
        }
        .zIndex(isActive ? 1 : 0)
        .onChange(of: suggestions) { _, _ in picked = nil }
        .onChange(of: isActive) { _, active in if !active { left() } }
        .onChange(of: store.state.phase) { _, phase in if phase == .editing && !isActive { left() } }
    }
}

// MARK: - Subviews
private extension MailRecipientRow {

    var store: MailComposeStore { composition.store }

    var typed: String {
        get { composition.typed[field] ?? "" }
        nonmutating set { composition.typed[field] = newValue }
    }

    var isActive: Bool { focus == .recipients(field) }

    var suggestions: [MailSuggestion] { typed.isEmpty ? [] : store.state.suggestions }

    var recipients: [MailRecipient] {
        switch field {
        case .primary: store.state.toRecipients
        case .copy: store.state.ccRecipients
        case .blindCopy: store.state.bccRecipients
        }
    }

    var input: some View {
        TextField(text: Binding(get: { typed }, set: { typed = $0 })) {
            if recipients.isEmpty && field == .primary { Text("mail.compose.to.prompt", bundle: .module) }
        }
        .textFieldStyle(.plain)
        .font(MacTypography.body)
        .frame(minWidth: 110)
        .frame(height: 22)
        .focused($focus, equals: .recipients(field))
        .autocorrectionDisabled()
        .onSubmit { if !take() { next() } }
        .onChange(of: typed) { _, new in changed(new) }
        .onKeyPress(keys: [.tab]) { press in
            guard !press.modifiers.contains(.shift) else { return .ignored }
            take()
            // What was no address waits to be corrected.
            if typed.isEmpty || store.state.phase == .loading { next() }
            return .handled
        }
        .onKeyPress(.downArrow) { pick(1) }
        .onKeyPress(.upArrow) { pick(-1) }
        .onKeyPress(.escape) {
            guard !suggestions.isEmpty else { return .ignored }
            store.send(.searchContacts(""))
            return .handled
        }
        .onKeyPress(.delete) {
            guard typed.isEmpty, let last = recipients.last else { return .ignored }
            store.send(.removeRecipient(address: last.address, field: field))
            return .handled
        }
        .accessibilityLabel(Text(title, bundle: .module))
        .accessibilityIdentifier(identifier)
    }

    func capsule(_ person: MailRecipient) -> some View {
        HStack(spacing: 5) {
            Text(verbatim: person.label).font(MacTypography.body).lineLimit(1)
            Button { store.send(.removeRecipient(address: person.address, field: field)) } label: {
                Image(systemName: "xmark").font(.system(size: 8, weight: .bold))
            }
            .buttonStyle(.plain)
            .foregroundStyle(.secondary)
            .macHelp(Text(verbatim: mailText("mail.compose.to.remove", person.label)))
        }
        .padding(.horizontal, 8)
        .frame(height: 22)
        .background(Theme.Colors.appAccent.opacity(0.13), in: .capsule)
        .help(person.address)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacMailIdentifiers.composeRecipientPrefix + person.address)
    }

    var list: some View {
        VStack(alignment: .leading, spacing: 1) {
            ForEach(Array(suggestions.enumerated()), id: \.element.id) { index, person in
                Button { add(person) } label: { row(person, isPicked: index == (picked ?? 0)) }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier(MacMailIdentifiers.composeSuggestionPrefix + person.address)
            }
        }
        .padding(5)
        .frame(width: 340)
        .background(.regularMaterial, in: .rect(cornerRadius: MacMetrics.Radius.medium))
        .overlay { RoundedRectangle(cornerRadius: MacMetrics.Radius.medium).strokeBorder(.separator) }
        .shadow(color: .black.opacity(0.16), radius: 10, y: 4)
    }

    func details(_ person: MailSuggestion) -> String {
        [person.address, person.relationship.map(MailFormatting.relationship)].compactMap(\.self)
            .joined(separator: mailSeparator)
    }

    func row(_ person: MailSuggestion, isPicked: Bool) -> some View {
        HStack(spacing: 8) {
            MailAvatar(name: person.name, address: person.address, size: 24)
            VStack(alignment: .leading, spacing: 0) {
                Text(verbatim: person.name.isEmpty ? person.address : person.name)
                    .font(MacTypography.body)
                    .lineLimit(1)
                Text(verbatim: details(person))
                    .font(MacTypography.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 6)
        .frame(height: 36)
        .macRow(isSelected: isPicked)
    }
}

// MARK: - Acting
private extension MailRecipientRow {

    func pick(_ step: Int) -> KeyPress.Result {
        guard !suggestions.isEmpty else { return .ignored }
        picked = min(max((picked ?? 0) + step, 0), suggestions.count - 1)
        return .handled
    }

    func changed(_ text: String) {
        if text.contains(where: MailAddressText.separators.contains) {
            take()
        } else {
            store.send(.searchContacts(text))
        }
    }

    /// Takes the person the arrows picked, else the address that is typed, else the first person suggested; answers
    /// whether there was anything to take.
    @discardableResult
    func take() -> Bool {
        let text = typed.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return false }
        if !text.contains("@") || picked != nil, let person = suggestions.dropFirst(picked ?? 0).first {
            add(person)
            return true
        }
        composition.commit(field)
        return true
    }

    func add(_ person: MailSuggestion) {
        store.send(.addRecipient(name: person.name, address: person.address, field: field))
        typed = ""
    }

    /// An address typed to its end counts also when the person goes on with the mouse.
    func left() {
        if typed.contains("@") { take() }
        store.send(.searchContacts(""))
    }
}
