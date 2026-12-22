import AppKit
import CoreKit
import DesignSystem
import MacKit
import SwiftUI
import UniformTypeIdentifiers

/// How the place an editor is in asks it to close: the person may have written something to keep.
@MainActor
final class MailComposeSession: ObservableObject {

    /// Counts the requests to close; the editor answers each of them.
    @Published private(set) var closeRequests = 0

    func requestClose() { closeRequests += 1 }
}

/// Writing a message: the recipients (people the person knows are suggested while typing), the account it is sent from,
/// the subject, the text and the files. The subject and the text stay in this view and go to the shared ViewModel when
/// the message is saved or sent. Leaving asks what to do with an unsent message; a place that takes the editor away
/// without asking leaves the message in the drafts.
struct MailComposeView: View {

    // MARK: - Dependencies
    @StateObject private var store: MailComposeStore
    @ObservedObject private var session: MailComposeSession
    /// Who a new message is for.
    private let address: String?
    private let onTitle: (String) -> Void
    /// What Escape does; nothing in a window of the message's own.
    private let onEscape: (() -> Void)?
    private let close: () -> Void

    // MARK: - State
    @State private var subject = ""
    @State private var text = ""
    @State private var saved: MailWriting?
    @State private var showsCopies = false
    @State private var asksToKeep = false
    @State private var picksFiles = false
    @State private var isDropTarget = false
    @State private var isFinished = false
    @FocusState private var focus: MailComposeFocus?
    /// Counts the times the text should take the focus, which is AppKit's to give.
    @State private var textFocus = 0

    // MARK: - Init
    init(
        start: MailComposeStart,
        address: String? = nil,
        models: any ScreenModelFactory,
        session: MailComposeSession,
        onTitle: @escaping (String) -> Void = { _ in },
        onEscape: (() -> Void)? = nil,
        close: @escaping () -> Void
    ) {
        _store = StateObject(wrappedValue: ScreenStore(models.makeMailCompose(start: start)))
        self.session = session
        self.address = address
        self.onTitle = onTitle
        self.onEscape = onEscape
        self.close = close
    }

    // MARK: - Body
    var body: some View {
        content
            .background(MacColors.page)
            .onExitCommand(perform: onEscape)
            .observing(store) { effect in
                switch effect {
                case .close: finish()
                }
            }
            .onChange(of: state.phase, initial: true) { _, phase in if phase == .editing { seed() } }
            .onChange(of: state.savePhase) { _, phase in if phase == .saved { saved = writing } }
            .onChange(of: state.sendPhase) { _, phase in if phase == .sent { closeAfterSending() } }
            .onChange(of: session.closeRequests) { _, _ in leave() }
            .onChange(of: title, initial: true) { _, new in onTitle(new) }
            .onDisappear(perform: keepWhatIsWritten)
            .confirmationDialog(
                Text("mail.compose.keep.title", bundle: .module), isPresented: $asksToKeep
            ) { keepButtons } message: { Text("mail.compose.keep.message", bundle: .module) }
            .fileImporter(isPresented: $picksFiles, allowedContentTypes: [.item], allowsMultipleSelection: true) {
                if case .success(let urls) = $0 { attach(MailFileReader.files(at: urls)) }
            }
            .dropDestination(for: URL.self, action: { urls, _ in
                attach(MailFileReader.files(at: urls))
                return urls.contains(where: \.isFileURL)
            }, isTargeted: { isDropTarget = $0 })
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(MacMailIdentifiers.composeScreen)
    }
}

typealias MailComposeStore = ScreenStore<MailComposeState, MailComposeAction, MailComposeEffect>

enum MailComposeFocus: Hashable {

    case recipients(MailRecipientField)
    case subject
}

// MARK: - Subviews
private extension MailComposeView {

    var state: MailComposeState { store.state }

    @ViewBuilder var content: some View {
        switch state.phase {
        case .loading: MacStatusView(.loading)
        case .failure(let failure):
            if let refusal = state.refusal {
                MacStatusView(.empty(
                    title: Text(verbatim: refusal.message),
                    symbol: "exclamationmark.triangle",
                    action: .init(Text("mail.message.retry", bundle: .module)) { store.send(.retry) }
                ))
            } else {
                MacStatusView(.failure(failure) { store.send(.retry) })
            }
        case .editing: editor
        }
    }

    var editor: some View {
        VStack(spacing: 0) {
            VStack(spacing: 0) {
                recipients(.primary, "mail.compose.to", MacMailIdentifiers.composeTo)
                    .overlay(alignment: .topTrailing) { if !showsCopies { copiesButton } }
                Divider()
                if showsCopies {
                    recipients(.copy, "mail.compose.cc", MacMailIdentifiers.composeCc)
                    Divider()
                    recipients(.blindCopy, "mail.compose.bcc", MacMailIdentifiers.composeBcc)
                    Divider()
                }
                if state.senders.count > 1 {
                    sender
                    Divider()
                }
                subjectRow
                Divider()
            }
            .padding(.horizontal, 18)
            // The suggestions of a recipient lie over the rows and the text below it.
            .zIndex(1)
            MailTextEditor(text: $text, focusRequests: textFocus, onEscape: onEscape, onFiles: attach)
                .accessibilityIdentifier(MacMailIdentifiers.composeBody)
            if !state.attachments.isEmpty { files }
            Divider()
            bottomBar
        }
        .overlay { if isDropTarget { dropHint } }
        .disabled(state.sendPhase == .sending || state.sendPhase == .sent)
    }

    func recipients(_ field: MailRecipientField, _ title: LocalizedStringKey, _ identifier: String) -> some View {
        MailRecipientRow(
            title: title,
            field: field,
            identifier: identifier,
            store: store,
            focus: $focus,
            trailing: trailingRoom(field),
            next: { focus = next(after: field) }
        )
    }

    /// The button that shows the other headers lies over the end of the first one.
    func trailingRoom(_ field: MailRecipientField) -> CGFloat {
        guard field == .primary else { return 0 }
        return showsCopies ? 0 : 90
    }

    func next(after field: MailRecipientField) -> MailComposeFocus {
        switch field {
        case .primary: showsCopies ? .recipients(.copy) : .subject
        case .copy: .recipients(.blindCopy)
        case .blindCopy: .subject
        }
    }

    var copiesButton: some View {
        Button {
            showsCopies = true
            focus = .recipients(.copy)
        } label: { Text("mail.compose.copies", bundle: .module) }
            .buttonStyle(.macQuiet)
            .padding(.top, 5)
            .accessibilityIdentifier(MacMailIdentifiers.composeCopies)
    }

    var sender: some View {
        MailComposeLabel("mail.compose.from") {
            Picker(selection: senderSelection) {
                ForEach(state.senders) { sender in
                    Text(verbatim: "\(sender.name) \u{2013} \(sender.address)").tag(Optional(sender.mailboxId))
                }
            } label: { EmptyView() }
                .labelsHidden()
                .buttonStyle(.borderless)
                .tint(.primary)
                .fixedSize()
                .accessibilityIdentifier(MacMailIdentifiers.composeSender)
            Spacer(minLength: 0)
        }
    }

    var senderSelection: Binding<String?> {
        Binding(get: { state.senderId }, set: { id in id.map { store.send(.selectSender(mailboxId: $0)) } })
    }

    var subjectRow: some View {
        MailComposeLabel("mail.compose.subject") {
            TextField(text: $subject) { EmptyView() }
                .textFieldStyle(.plain)
                .font(.system(size: 13, weight: .medium))
                .focused($focus, equals: .subject)
                .onSubmit { textFocus += 1 }
                .onKeyPress(keys: [.tab]) { press in
                    if press.modifiers.contains(.shift) {
                        focus = .recipients(showsCopies ? .blindCopy : .primary)
                    } else {
                        textFocus += 1
                    }
                    return .handled
                }
                .accessibilityLabel(Text("mail.compose.subject", bundle: .module))
                .accessibilityIdentifier(MacMailIdentifiers.composeSubject)
        }
    }

    var files: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                ForEach(state.attachments) { file in
                    MailComposeFileTile(file: file) { store.send(.removeAttachment(id: file.id)) }
                }
            }
            .padding(.horizontal, 18)
            .padding(.vertical, 10)
        }
        .scrollIndicators(.never)
    }

    var bottomBar: some View {
        HStack(spacing: 8) {
            Button(action: send) {
                Label { Text("mail.compose.send", bundle: .module) } icon: { Image(systemName: "paperplane.fill") }
            }
            .buttonStyle(.macPrimary)
            .disabled(!canSend)
            .keyboardShortcut(.return, modifiers: .command)
            .help(mailText("mail.compose.send") + " \u{2318}\u{21A9}")
            .accessibilityIdentifier(MacMailIdentifiers.composeSend)
            Button { picksFiles = true } label: { Image(systemName: "paperclip") }
                .buttonStyle(.macIcon)
                .keyboardShortcut("a", modifiers: [.command, .shift])
                .macHelp(Text("mail.compose.attach", bundle: .module))
                .accessibilityIdentifier(MacMailIdentifiers.composeAttach)
            Button(action: save) { Image(systemName: "tray.and.arrow.down") }
                .buttonStyle(.macIcon)
                .keyboardShortcut("s", modifiers: .command)
                .disabled(state.senderId == nil || state.savePhase == .saving || !isUnsaved)
                .macHelp(Text("mail.compose.save", bundle: .module))
                .accessibilityIdentifier(MacMailIdentifiers.composeSave)
            status
            Spacer(minLength: 0)
            Button(action: leave) { Image(systemName: "trash") }
                .buttonStyle(.macIcon)
                .macHelp(Text("mail.compose.discard", bundle: .module))
                .accessibilityIdentifier(MacMailIdentifiers.composeClose)
        }
        .padding(.horizontal, 14)
        .frame(height: 48)
    }

    /// Where the message is on its way, or why it did not go.
    var status: some View {
        MailComposeStatus(state: state, hasFailedFile: state.attachments.contains { $0.phase == .failed })
            .accessibilityIdentifier(MacMailIdentifiers.composeStatus)
    }

    var dropHint: some View {
        RoundedRectangle(cornerRadius: MacMetrics.Radius.medium)
            .strokeBorder(Theme.Colors.appAccent, style: StrokeStyle(lineWidth: 2, dash: [6, 4]))
            .background(Theme.Colors.appAccent.opacity(0.08), in: .rect(cornerRadius: MacMetrics.Radius.medium))
            .overlay {
                Label { Text("mail.compose.drop", bundle: .module) } icon: { Image(systemName: "paperclip") }
                    .font(MacTypography.sectionTitle)
                    .foregroundStyle(Theme.Colors.appAccent)
            }
            .padding(6)
            .allowsHitTesting(false)
    }

    @ViewBuilder var keepButtons: some View {
        Button { store.send(.saveDraft(subject: subject, body: text, close: true)) } label: {
            Text("mail.compose.save", bundle: .module)
        }
        Button(role: .destructive) { store.send(.cancel) } label: { Text("mail.compose.discard", bundle: .module) }
        Button(role: .cancel) {} label: { Text("mail.compose.cancel", bundle: .module) }
    }
}

// MARK: - Acting
private extension MailComposeView {

    var writing: MailWriting { MailWriting(state: state, subject: subject, body: text) }

    /// Whether leaving would lose something the drafts do not have.
    var isUnsaved: Bool { saved.map { $0 != writing } ?? false }

    var title: String {
        let trimmed = subject.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? mailText("mail.compose.title") : trimmed
    }

    var canSend: Bool {
        !state.toRecipients.isEmpty && state.sendPhase != .sending
            && state.attachments.allSatisfy { $0.phase == .ready }
    }

    /// Puts the draft into the fields, once.
    func seed() {
        guard saved == nil else { return }
        subject = state.initialSubject
        text = state.initialBody
        showsCopies = !state.ccRecipients.isEmpty || !state.bccRecipients.isEmpty
        saved = writing
        if let address { store.send(.addAddress(address, field: .primary)) }
        if state.toRecipients.isEmpty && address == nil {
            focus = .recipients(.primary)
        } else if subject.isEmpty {
            focus = .subject
        } else {
            textFocus += 1
        }
    }

    func send() {
        guard canSend else { return }
        store.send(.send(subject: subject, body: text))
    }

    func save() { store.send(.saveDraft(subject: subject, body: text, close: false)) }

    func attach(_ files: [MailComposeFile]) {
        guard !files.isEmpty else { return }
        store.send(.attachFiles(files, subject: subject, body: text))
    }

    func leave() {
        let isLosing = isUnsaved && !writing.isBlank && state.sendPhase != .sent
        if isLosing { asksToKeep = true } else { store.send(.cancel) }
    }

    func finish() {
        isFinished = true
        close()
    }

    /// The message says where it went before the window goes.
    func closeAfterSending() {
        isFinished = true
        Task {
            try? await Task.sleep(for: .seconds(1.1))
            close()
        }
    }

    /// The editor goes without having been asked: a tab was closed, the panel was dismissed. What is written stays in
    /// the drafts, and a draft made only for this screen goes when nothing was written. The store lives until the
    /// server has been told.
    func keepWhatIsWritten() {
        guard !isFinished, state.phase == .editing else { return }
        let keeps = isUnsaved && !writing.isBlank
        store.send(keeps ? .saveDraft(subject: subject, body: text, close: true) : .cancel)
        Task { [store] in
            try? await Task.sleep(for: .seconds(30))
            _ = store.state
        }
    }
}
