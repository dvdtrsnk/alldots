import CoreKit
import MacKit
import SwiftUI

/// The field the person writes to Semp in: the objects of the message, the text, and under it what can be added to it.
/// Return sends, ⇧Return starts a new line, ↑ in an empty field brings back what was sent before. The text stays here
/// until it is sent; the shared ViewModel then holds the message and its delivery.
struct SempComposer: View {

    // MARK: - Dependencies
    let state: SempThreadState
    @Binding var draft: String
    /// Asks for the focus whenever it changes.
    let focus: Int
    let send: (SempThreadAction) -> Void
    /// Gives an object to the message.
    let attach: (SempTarget) -> Void
    /// Gives files to the message.
    let addFiles: @MainActor (SempReadFiles) -> Void
    /// The files picked for the message and still being read, which the message waits for.
    @ObservedObject var reads: PendingReads
    /// The objects mentioned in the draft.
    @Binding var mentions: [SempDraftMention]
    @Environment(\.macSempObjects)
    private var objects
    @Environment(\.macTextScale)
    private var scale
    @Environment(\.macPageIsActive)
    private var isActive

    // MARK: - Properties
    @State private var recall = SempRecall()
    @State private var recalled: String?
    @State private var dictation = 0
    @State private var caret = 0
    @State private var chosen = 0

    // MARK: - Body
    var body: some View {
        VStack(spacing: MacMetrics.Spacing.small) {
            if let mention = offered {
                SempMentionList(mention: mention, selected: selection(in: mention), choose: choose)
            } else if state.mention?.isFailed == true {
                SempMentionFailure()
            }
            box
        }
        .onChange(of: draft) { _, text in
            if text != recalled { recall.settle() }
        }
        .onChange(of: Written(text: draft, caret: caret, mentions: mentions)) { _, written in
            send(.compose(text: written.text, caret: written.caret, mentions: written.mentions))
        }
        .onChange(of: state.mention?.query) { chosen = 0 }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacSempIdentifiers.composer)
    }
}

// MARK: - Subviews
private extension SempComposer {

    var box: some View {
        VStack(alignment: .leading, spacing: 8) {
            if !state.attachments.isEmpty { attachments }
            if !state.files.isEmpty { SempFileChips(files: state.files, send: send) }
            SempField(
                text: $draft, placeholder: placeholder, identifier: MacSempIdentifiers.composerField,
                fontSize: SempStyle.textSize * scale, isActive: isActive, focus: focus, dictation: dictation,
                onKey: take, mentions: $mentions, caret: $caret, isListOpen: offered != nil,
                onPasteFiles: pasteFiles
            )
                .padding(.horizontal, 4)
            tools
        }
        .padding(.horizontal, 10)
        .padding(.top, 10)
        .padding(.bottom, 7)
        .macGlass(.bar, in: .rect(cornerRadius: SempStyle.composerRadius))
    }

    /// Files go with a message of a chat only.
    var takesFiles: Bool { state.type == .chat }

    var pasteFiles: (@MainActor (NSPasteboard) -> Void)? {
        guard takesFiles else { return nil }
        let addFiles = addFiles
        let reads = reads
        return { pasteboard in
            let sources = SempFileIntake.sources(pasteboard)
            // A read holds nothing that holds `reads`, so that closing the conversation cancels it.
            reads.startFileRead {
                let files = await SempFileIntake.read(sources)
                guard !Task.isCancelled else { return false }
                addFiles(files)
                return files.hasUnreadable
            }
        }
    }

    var attachments: some View {
        SempFlow(spacing: 6) {
            ForEach(state.attachments) { attachment in
                SempChipView(kind: attachment.kind, label: attachment.title, help: attachment.meta) {
                    send(.dismiss(.attachment(key: attachment.id)))
                }
                .accessibilityIdentifier(MacSempIdentifiers.attachmentPrefix + attachment.id)
            }
        }
    }

    var tools: some View {
        HStack(spacing: 2) {
            if takesFiles { SempAttachButton(take: addFiles, reads: reads) }
            if state.canAttach, let objects {
                SempSubjectButton(objects: objects, attached: state.attachments, attach: attach)
            }
            Spacer(minLength: 4)
            Button { dictation += 1 } label: { Image(systemName: "mic") }
                .macButton(.icon)
                .macHelp(Text("semp.composer.dictate", bundle: .module))
                .accessibilityIdentifier(MacSempIdentifiers.dictate)
            Button(action: submit) {
                Image(systemName: "arrow.up").fontWeight(.semibold)
            }
            .buttonBorderShape(.circle)
            .macButton(.primary)
            .disabled(!canSend)
            .macHelp(Text("semp.composer.send", bundle: .module))
            .accessibilityIdentifier(MacSempIdentifiers.send)
        }
    }

    var placeholder: String {
        switch state.type {
        case .item: String(localized: "semp.composer.placeholder.item", bundle: .module)
        case .tick: String(localized: "semp.composer.placeholder.tick", bundle: .module)
        case .chat:
            if let only = state.attachments.first, state.attachments.count == 1 {
                String(
                    format: String(localized: "semp.composer.placeholder.one", bundle: .module),
                    locale: .current,
                    only.kind.nameWith
                )
            } else if state.attachments.isEmpty {
                String(localized: "semp.composer.placeholder", bundle: .module)
            } else {
                String(localized: "semp.composer.placeholder.many", bundle: .module)
            }
        }
    }
}

// MARK: - Writing
private extension SempComposer {

    /// The list under the `@` being typed, when it has something to choose.
    var offered: SempMentionState? {
        guard let mention = state.mention, !mention.suggestions.isEmpty else { return nil }
        return mention
    }

    func selection(in mention: SempMentionState) -> Int { min(chosen, mention.suggestions.count - 1) }

    func choose(_ suggestion: SempMentionSuggestion) {
        guard let mention = state.mention, let next = SempDraftMentions.choosing(
            suggestion, in: draft, from: mention.start, caret: caret, mentions: mentions
        ) else { return }
        draft = next.text
        mentions = next.mentions
        caret = next.caret
    }

    /// What Kotlin takes, once every picked file has been handed to it; anything else it drops without a word, so the
    /// draft must stay.
    var canSend: Bool {
        !reads.isReading && !state.sendBlocked
            && (!draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || state.hasSendables)
    }

    var sent: [String] { state.entries.filter { $0.role == .user }.compactMap(\.text) }

    func submit() {
        guard canSend else { return }
        send(.send(draft, mentions: mentions))
        recall.settle()
        mentions = []
        draft = ""
    }

    /// A key while the list of objects is open; nil for one the list has no use for.
    func takeInList(_ key: SempField.Key, _ mention: SempMentionState) -> Bool {
        switch key {
        case .submit, .complete: choose(mention.suggestions[selection(in: mention)])
        case .previous: chosen = max(selection(in: mention) - 1, 0)
        case .next: chosen = min(selection(in: mention) + 1, mention.suggestions.count - 1)
        case .escape: send(.closeMentions)
        }
        return true
    }

    func take(_ key: SempField.Key) -> Bool {
        if let mention = offered { return takeInList(key, mention) }
        switch key {
        case .complete: return false
        case .submit: submit()
        case .previous:
            guard draft.isEmpty || recall.isActive else { return false }
            show(recall.previous(in: sent, writing: draft))
        case .next:
            guard recall.isActive else { return false }
            show(recall.next(in: sent))
        case .escape:
            if recall.isActive { show(recall.leave()) } else { NSApp.keyWindow?.makeFirstResponder(nil) }
        }
        return true
    }

    func show(_ text: String?) {
        guard let text else { return }
        recalled = text
        mentions = []
        caret = (text as NSString).length
        draft = text
    }
}

/// What the list of objects follows: the text, the caret in it and the mentions already made.
private struct Written: Equatable {

    let text: String
    let caret: Int
    let mentions: [SempDraftMention]
}

/// Offers the page in front as an object of the message: "+ Web Kavárny Alma".
private struct SempSubjectButton: View {

    // MARK: - Dependencies
    @ObservedObject var objects: MacSempObjects
    let attached: [SempAttachment]
    let attach: (SempTarget) -> Void

    // MARK: - Body
    var body: some View {
        if let subject = objects.subject, !isAttached(subject) {
            Button { attach(subject) } label: {
                HStack(spacing: 5) {
                    Image(systemName: "plus").imageScale(.small)
                    Image(systemName: subject.kind.symbol).foregroundStyle(subject.kind.color).imageScale(.small)
                    Text(verbatim: subject.title).lineLimit(1).truncationMode(.tail)
                }
                .sempHug(maxWidth: 200)
            }
            .macButton(.quiet)
            .help(help(subject))
            .accessibilityLabel(help(subject))
            .accessibilityIdentifier(MacSempIdentifiers.attachSubject)
        }
    }

    // MARK: - Private
    private func help(_ subject: SempTarget) -> String {
        String(
            format: String(localized: "semp.composer.attachPage", bundle: .module), locale: .current, subject.title
        )
    }

    /// Whether there is nothing to offer: the page is attached already, or cannot be sent.
    private func isAttached(_ subject: SempTarget) -> Bool {
        guard let key = subject.attachmentKey else { return true }
        return attached.contains { $0.id == key }
    }
}
