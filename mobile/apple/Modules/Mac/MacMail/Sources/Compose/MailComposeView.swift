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
/// the subject, the text and the files. Leaving asks what to do with an unsent message; a place that takes the editor
/// away without asking leaves the message in the drafts.
struct MailComposeView: View {

    // MARK: - Dependencies
    @ObservedObject var composition: MailComposition
    @ObservedObject var session: MailComposeSession
    var onTitle: (String) -> Void = { _ in }
    /// What Escape does; nothing in a window of the message's own.
    var onEscape: (() -> Void)?
    let close: () -> Void

    // MARK: - State
    @State private var showsCopies = false
    @State private var asksToKeep = false
    @State private var asksToDiscard = false
    @State private var picksFiles = false
    @State private var isDropTarget = false
    @State private var isGone = false
    @FocusState private var focus: MailComposeFocus?
    /// Counts the times the text should take the focus, which is AppKit's to give.
    @State private var textFocus = 0

    // MARK: - Body
    var body: some View {
        content
            .onExitCommand(perform: onEscape)
            .observing(composition.store) { effect in
                switch effect {
                case .close: finish()
                }
            }
            .task(id: composition.isWritable) { if composition.isWritable { await begin() } }
            .onChange(of: composition.isSeeded, initial: true) { _, isSeeded in if isSeeded { showUsedCopies() } }
            .onChange(of: state.ccRecipients.isEmpty) { _, _ in showUsedCopies() }
            .onChange(of: state.sendPhase) { _, phase in if phase == .sent { closeAfterSending() } }
            .onChange(of: session.closeRequests) { _, _ in leave() }
            .onChange(of: title, initial: true) { _, new in onTitle(new) }
            .onDisappear {
                isGone = true
                MailComposeWindows.shared.keep(composition)
            }
            .confirmationDialog(
                Text("mail.compose.keep.title", bundle: .module), isPresented: $asksToKeep
            ) { keepButtons } message: { Text("mail.compose.keep.message", bundle: .module) }
            .confirmationDialog(
                Text("mail.drafts.discard.title", bundle: .module), isPresented: $asksToDiscard
            ) {
                Button(role: .destructive, action: composition.discard) {
                    Text("mail.compose.discard", bundle: .module)
                }
            } message: { Text("mail.drafts.discard.message", bundle: .module) }
            .fileImporter(isPresented: $picksFiles, allowedContentTypes: [.item], allowsMultipleSelection: true) {
                composition.attach((try? $0.get()).map { .files($0) } ?? .unreadable)
            }
            .dropDestination(for: URL.self, action: { urls, _ in
                composition.attach(.files(urls))
                return urls.contains(where: \.isFileURL)
            }, isTargeted: { isDropTarget = $0 })
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(MacMailIdentifiers.composeScreen)
    }
}

enum MailComposeFocus: Hashable {

    case recipients(MailRecipientField)
    case subject
}

// MARK: - Subviews
private extension MailComposeView {

    var state: MailComposeState { composition.state }

    var store: MailComposeStore { composition.store }

    @ViewBuilder var content: some View {
        switch state.phase {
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
        case .loading, .editing:
            // One view for both, or the fields would lose the keyboard when the accounts are there.
            if composition.isWritable { editor } else { MacStatusView(.loading) }
        }
    }

    var editor: some View {
        VStack(spacing: 0) {
            VStack(spacing: 0) {
                recipients(.primary, "mail.compose.to", MacMailIdentifiers.composeTo)
                    .overlay(alignment: .topTrailing) { if !showsCopies { copiesButton } }
                line
                if showsCopies {
                    recipients(.copy, "mail.compose.cc", MacMailIdentifiers.composeCc)
                    line
                    recipients(.blindCopy, "mail.compose.bcc", MacMailIdentifiers.composeBcc)
                    line
                }
                if state.senders.count > 1 {
                    sender
                    line
                }
                subjectRow
                line
            }
            .padding(.horizontal, 18)
            // The suggestions of a recipient lie over the rows and the text below it.
            .zIndex(1)
            MailSeenInLine(projects: state.seenIn)
                .padding(.horizontal, 18)
                .padding(.top, state.seenIn.isEmpty ? 0 : 8)
                .frame(maxWidth: .infinity, alignment: .leading)
            MailTextEditor(
                text: $composition.text, focusRequests: textFocus, onEscape: onEscape, onFiles: composition.attach
            )
                .accessibilityIdentifier(MacMailIdentifiers.composeBody)
            if !state.attachments.isEmpty { files }
            line
            bottomBar
        }
        .overlay { if isDropTarget { dropHint } }
        .disabled(state.sendPhase == .sending || state.sendPhase == .sent)
    }

    /// Between the rows. The system's own is too dark on the glass of the panel that creates a message.
    var line: some View { MacColors.separator.frame(height: 1) }

    func recipients(_ field: MailRecipientField, _ title: LocalizedStringKey, _ identifier: String) -> some View {
        MailRecipientRow(
            title: title,
            field: field,
            identifier: identifier,
            composition: composition,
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
            .macButton(.quiet)
            .padding(.top, 5)
            .accessibilityIdentifier(MacMailIdentifiers.composeCopies)
    }

    var sender: some View {
        MailComposeLabel("mail.compose.from") {
            Picker(selection: senderSelection) {
                ForEach(state.senders) { sender in
                    Text(verbatim: "\(sender.name) \u{2013} \(sender.address)").tag(Optional(sender.mailboxId))
                }
            } label: { Text("mail.compose.from", bundle: .module) }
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
            TextField(text: $composition.subject) { EmptyView() }
                .textFieldStyle(.plain)
                .font(MacTypography.bodyStrong)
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
            Button(action: composition.send) {
                Label { Text("mail.compose.send", bundle: .module) } icon: { Image(systemName: "paperplane.fill") }
            }
            .macButton(.primary)
            .disabled(!composition.canSend)
            .keyboardShortcut(.return, modifiers: .command)
            .help(mailText("mail.compose.send") + " \u{2318}\u{21A9}")
            .accessibilityIdentifier(MacMailIdentifiers.composeSend)
            Button { picksFiles = true } label: { Image(systemName: "paperclip") }
                .macButton(.icon)
                .keyboardShortcut("a", modifiers: [.command, .shift])
                .macHelp(Text("mail.compose.attach", bundle: .module))
                .accessibilityIdentifier(MacMailIdentifiers.composeAttach)
            Button { composition.save() } label: { Image(systemName: "tray.and.arrow.down") }
                .macButton(.icon)
                .keyboardShortcut("s", modifiers: .command)
                .disabled(state.senderId == nil || !composition.losesWriting)
                .macHelp(Text("mail.compose.save", bundle: .module))
                .accessibilityIdentifier(MacMailIdentifiers.composeSave)
            status
            Spacer(minLength: 0)
            Button(action: discard) { Image(systemName: "trash") }
                .macButton(.icon)
                .macHelp(Text("mail.compose.discard", bundle: .module))
                .accessibilityIdentifier(MacMailIdentifiers.composeClose)
        }
        .padding(.horizontal, 14)
        .frame(height: 48)
    }

    /// Where the message is on its way, or why it did not go.
    var status: some View {
        MailComposeStatus(
            state: state, isReading: composition.isReading, fileProblem: composition.fileProblem
        )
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
        Button { composition.save(closing: true) } label: { Text("mail.compose.save", bundle: .module) }
        Button(role: .destructive, action: composition.abandon) { Text("mail.compose.dontSave", bundle: .module) }
        Button(role: .cancel) {} label: { Text("mail.compose.cancel", bundle: .module) }
    }
}

// MARK: - Acting
private extension MailComposeView {

    var title: String {
        let trimmed = composition.subject.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? mailText("mail.compose.title") : trimmed
    }

    func showUsedCopies() {
        let state = composition.store.currentState
        showsCopies = showsCopies || !state.ccRecipients.isEmpty || !state.bccRecipients.isEmpty
    }

    /// Puts the keyboard where the person goes on.
    func begin() async {
        let state = composition.store.currentState
        if composition.start.isReply {
            textFocus += 1
        } else if state.toRecipients.isEmpty {
            await focusFirst(.recipients(.primary))
        } else if composition.subject.isEmpty {
            await focusFirst(.subject)
        } else {
            textFocus += 1
        }
    }

    /// SwiftUI drops a focus asked for while the panel or window is still being shown, so this asks until a field
    /// has it.
    func focusFirst(_ field: MailComposeFocus) async {
        for _ in 0..<40 where focus == nil {
            focus = field
            guard (try? await Task.sleep(for: .milliseconds(20))) != nil else { return }
        }
    }

    func leave() {
        if composition.losesWriting { asksToKeep = true } else { composition.abandon() }
    }

    func discard() {
        if composition.losesWriting || composition.isInDrafts { asksToDiscard = true } else { composition.abandon() }
    }

    func finish() {
        composition.finish()
        close()
    }

    /// The message says where it went before its place closes, unless the person closed it first.
    func closeAfterSending() {
        Task {
            try? await Task.sleep(for: .seconds(1.1))
            if !isGone { close() }
        }
    }
}
