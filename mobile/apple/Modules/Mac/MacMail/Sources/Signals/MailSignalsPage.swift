import CoreKit
import DesignSystem
import MacKit
import SwiftUI

typealias MailSignalsStore = ScreenStore<ProjectMailSignalsState, ProjectMailSignalsAction, Never>

/// The mail signals of a project: its people (read only), its own domains, addresses and keywords, and the open
/// conversations they match, previewed while the lists change. Save keeps the lists; Assign gives the project to the
/// conversations the saved signals match.
struct MailSignalsPage: View {

    // MARK: - Dependencies
    let projectId: String
    @StateObject private var store: MailSignalsStore

    // MARK: - Init
    init(projectId: String, models: any ScreenModelFactory) {
        self.projectId = projectId
        _store = StateObject(wrappedValue: ScreenStore(models.makeProjectMailSignals(projectId: projectId)))
    }

    // MARK: - Body
    var body: some View {
        content
            .observing(store)
            .macPage(title: mailText("mail.signals.title"), breadcrumb: [
                MacCrumb(
                    CollectionTitleHints.itemTitle(id: projectId) ?? mailText("mail.signals.project"),
                    destination: .project(id: projectId)
                )
            ], actions: { save })
            .macCommands([
                MacCommand(
                    "mail.signals.save", title: mailText("mail.signals.save"), menu: .file, shortcut: MacShortcut("s"),
                    isEnabled: store.state.canSave
                ) { store.send(.save) }
            ])
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(MacMailIdentifiers.signalsScreen)
    }
}

// MARK: - Subviews
private extension MailSignalsPage {

    var state: ProjectMailSignalsState { store.state }

    var save: some View {
        Button { store.send(.save) } label: { Text("mail.signals.save", bundle: .module) }
            .buttonStyle(.macPrimary)
            .disabled(!state.canSave)
            .accessibilityIdentifier(MacMailIdentifiers.signalsSave)
    }

    @ViewBuilder var content: some View {
        switch state.phase {
        case .loading: MacStatusView(.loading)
        case .error: MacStatusView(.failure(state.failure) { store.send(.retry) })
        case .ready: form
        }
    }

    var form: some View {
        MacReadingPage {
            VStack(alignment: .leading, spacing: 26) {
                Text("mail.signals.title", bundle: .module).font(MacTypography.pageTitle)
                if let failure = state.saveFailure ?? state.assignFailure {
                    MailNotice(
                        symbol: "exclamationmark.triangle.fill",
                        text: mailText(
                            state.saveFailure == nil ? "mail.signals.assignFailed" : "mail.signals.saveFailed"
                        ),
                        detail: failure.kind.macMessage,
                        dismiss: { store.send(.dismissFailure) }
                    )
                }
                people
                list(.domains, title: "mail.signals.domains", footer: "mail.signals.domains.footer")
                list(.addresses, title: "mail.signals.addresses", footer: "mail.signals.addresses.footer")
                list(.keywords, title: "mail.signals.keywords", footer: "mail.signals.keywords.footer")
                MailSignalsPreview(state: state) { store.send($0) }
            }
        }
    }

    var people: some View {
        MailSignalsSection(title: "mail.signals.people", footer: "mail.signals.people.footer") {
            if state.people.isEmpty {
                Text("mail.signals.people.empty", bundle: .module).foregroundStyle(.secondary)
            }
            MailFlow {
                ForEach(state.people) { person in
                    MailSignalChip(text: person.name.isEmpty ? person.address : person.name, detail: person.address)
                        .accessibilityIdentifier(MacMailIdentifiers.signalsPersonPrefix + person.address)
                }
            }
        }
    }

    func list(_ field: MailSignalField, title: LocalizedStringKey, footer: LocalizedStringKey) -> some View {
        MailSignalsSection(title: title, footer: footer) {
            if !state.values(field).isEmpty {
                MailFlow {
                    ForEach(state.values(field), id: \.self) { value in
                        MailSignalChip(text: value) { store.send(.remove(field, value: value)) }
                            .accessibilityIdentifier(
                                MacMailIdentifiers.signalsRemovePrefix + field.identifier + "." + value
                            )
                    }
                }
            }
            MailSignalInput(field: field, sharedText: state.input(field)) { store.send($0) }
            if state.invalidField == field {
                Text(field.invalidMessage, bundle: .module)
                    .font(MacTypography.caption)
                    .foregroundStyle(Theme.Colors.destructive)
                    .accessibilityIdentifier(MacMailIdentifiers.signalsInvalidPrefix + field.identifier)
            }
        }
    }
}

/// A titled part of the page with the sentence that explains it.
struct MailSignalsSection<Content: View>: View {

    // MARK: - Dependencies
    let title: LocalizedStringKey
    let footer: LocalizedStringKey?
    @ViewBuilder let content: Content

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title, bundle: .module).font(MacTypography.sectionTitle).accessibilityAddTraits(.isHeader)
                if let footer {
                    Text(footer, bundle: .module)
                        .font(MacTypography.caption)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            content
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// One signal as a capsule; one of the project's own can be taken off.
private struct MailSignalChip: View {

    let text: String
    var detail: String?
    var remove: (() -> Void)?

    var body: some View {
        HStack(spacing: 6) {
            Text(verbatim: text).font(MacTypography.body).lineLimit(1)
            if let remove {
                Button(action: remove) { Image(systemName: "xmark").font(.system(size: 8, weight: .bold)) }
                    .buttonStyle(.plain)
                    .foregroundStyle(.secondary)
                    .macHelp(Text(verbatim: mailText("mail.signals.remove", text)))
            }
        }
        .padding(.horizontal, 9)
        .frame(height: 24)
        .background(Color.secondary.opacity(0.12), in: .capsule)
        .help(detail ?? text)
    }
}

/// The field that adds a value to one list of the signals. The text lives in the shared state; the field keeps a copy
/// while the person types. The shared text arrives a moment after each keystroke, so a shared text the field sent
/// itself is only acknowledged; any other one (an added value empties the field) replaces the copy.
private struct MailSignalInput: View {

    // MARK: - Dependencies
    let field: MailSignalField
    let sharedText: String
    let send: (ProjectMailSignalsAction) -> Void

    // MARK: - State
    @State private var text = ""
    /// What the field sent and the shared state has not shown yet, oldest first.
    @State private var unacknowledged: [String] = []

    // MARK: - Body
    var body: some View {
        TextField(text: $text) { Text(field.placeholder, bundle: .module) }
            .textFieldStyle(.plain)
            .font(MacTypography.body)
            .padding(.horizontal, 9)
            .frame(maxWidth: 340)
            .frame(height: 28)
            .background(Color.primary.opacity(0.06), in: .rect(cornerRadius: MacMetrics.Radius.small))
            .onSubmit { send(.add(field)) }
            .onAppear { text = sharedText }
            .onChange(of: text) { _, new in
                guard new != sharedText else { return }
                unacknowledged.append(new)
                send(.editInput(field, text: new))
            }
            .onChange(of: sharedText) { _, new in
                if let sent = unacknowledged.firstIndex(of: new) {
                    unacknowledged.removeFirst(sent + 1)
                } else {
                    unacknowledged = []
                    text = new
                }
            }
            .accessibilityIdentifier(MacMailIdentifiers.signalsInputPrefix + field.identifier)
    }
}

// MARK: - Field
private extension MailSignalField {

    var identifier: String {
        switch self {
        case .domains: "domains"
        case .addresses: "addresses"
        case .keywords: "keywords"
        }
    }

    var placeholder: LocalizedStringKey {
        switch self {
        case .domains: "mail.signals.domains.placeholder"
        case .addresses: "mail.signals.addresses.placeholder"
        case .keywords: "mail.signals.keywords.placeholder"
        }
    }

    var invalidMessage: LocalizedStringKey {
        switch self {
        case .domains: "mail.signals.domains.invalid"
        case .addresses: "mail.signals.addresses.invalid"
        case .keywords: "mail.signals.keywords.invalid"
        }
    }
}
