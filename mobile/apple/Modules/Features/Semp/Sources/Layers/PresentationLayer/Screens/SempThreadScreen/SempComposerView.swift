import CoreKit
import DesignSystem
import SwiftUI

/// The field the person writes to Semp in: what goes with the message above it, the "+" of attachments, the text with
/// its mentions and the send button. The text stays here until it is sent; the Kotlin ViewModel then holds the message
/// and its delivery.
struct SempComposerView: View {

    // MARK: - Dependencies
    let state: SempThreadState
    let send: (SempThreadAction) -> Void

    // MARK: - State
    @State private var text = AttributedString()
    @State private var selection = AttributedTextSelection()
    @State private var draft = SempDraft()
    @State private var unreadable = false
    @StateObject private var reads = PendingReads()

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let mention = state.mention {
                SempMentionList(
                    mention: mention,
                    choose: { choose($0, from: mention.start) },
                    close: { send(.closeMentions) }
                )
            }
            if !state.attachments.isEmpty || !state.files.isEmpty { attachments }
            HStack(alignment: .bottom, spacing: 4) {
                if state.type == .chat {
                    // Neither callback holds this view, whose `reads` a read would then keep alive.
                    SempAttachMenu(
                        onPick: { [send] file in
                            send(.attachFile(name: file.name, mimeType: file.mimeType, data: file.data))
                        },
                        onUnreadable: { [isUnreadable = $unreadable] in isUnreadable.wrappedValue = true },
                        reads: reads
                    )
                }
                field
                sendButton
            }
            .padding(.leading, state.type == .chat ? 6 : 16)
            .padding(.trailing, 6)
            .padding(.vertical, 4)
            .glassEffect(.regular, in: RoundedRectangle(cornerRadius: 24))
        }
        .padding(.horizontal, Theme.Spacing.medium)
        .padding(.bottom, Theme.Spacing.small)
        .alert(
            Text("semp.attach.failed", bundle: .module),
            isPresented: $unreadable,
            actions: { Button {} label: { Text("semp.action.dismiss", bundle: .module) } }
        )
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(SempIdentifiers.composer)
    }
}

// MARK: - Subviews
private extension SempComposerView {

    var attachments: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack {
                ForEach(state.attachments) { attachment in
                    SempChipView(kind: attachment.kind, label: attachment.title) {
                        send(.dismiss(.attachment(key: attachment.id)))
                    }
                    .accessibilityIdentifier(SempIdentifiers.attachmentPrefix + attachment.id)
                }
                ForEach(state.files) { file in
                    SempFileChipView(
                        file: file,
                        retry: { send(.retryFile(id: file.id)) },
                        remove: { send(.dismiss(.file(id: file.id))) }
                    )
                }
            }
        }
    }

    /// The editor is as tall as its text up to six lines, then it scrolls.
    var field: some View {
        Text(verbatim: draft.text.isEmpty || draft.text.hasSuffix("\n") ? draft.text + " " : draft.text)
            .lineLimit(6)
            .padding(.horizontal, 5)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity, alignment: .leading)
            .hidden()
            .accessibilityHidden(true)
            .overlay {
                TextEditor(text: $text, selection: $selection)
                    .scrollContentBackground(.hidden)
                    .textInputFormattingControlVisibility(.hidden, for: .all)
                    .accessibilityIdentifier(SempIdentifiers.composerField)
            }
            .overlay(alignment: .leading) {
                if draft.text.isEmpty {
                    Text(placeholder)
                        .foregroundStyle(.tertiary)
                        .lineLimit(1)
                        .padding(.horizontal, 5)
                        .allowsHitTesting(false)
                        .accessibilityHidden(true)
                }
            }
            .onChange(of: text) { follow() }
            .onChange(of: selection) { follow() }
    }

    var sendButton: some View {
        Button(action: submit) {
            Image(systemName: "arrow.up.circle.fill").font(.title)
        }
        .buttonStyle(.plain)
        .foregroundStyle(canSend ? Theme.Colors.brand : Color.secondary.opacity(0.4))
        .disabled(!canSend)
        .frame(height: 36)
        .accessibilityLabel(Text("semp.composer.send", bundle: .module))
        .accessibilityIdentifier(SempIdentifiers.send)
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

// MARK: - Private
private extension SempComposerView {

    /// What the shared layer takes, once every picked file has been handed to it.
    var canSend: Bool {
        let hasText = !draft.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        return !reads.isReading && !state.sendBlocked && (hasText || state.hasSendables)
    }

    func submit() {
        guard canSend else { return }
        send(.send(draft.text, mentions: draft.mentions))
        show(SempDraft())
        send(.compose(text: "", caret: 0, mentions: []))
    }

    /// Takes the editor's change into the draft, draws the mentions and tells the shared layer.
    func follow() {
        let plain = String(text.characters)
        let caret = SempDraftText.caret(of: selection, in: text)
        var next = draft
        if plain == draft.text {
            next.caret = caret
        } else {
            next = draft.edited(to: plain, caret: caret)
        }
        guard next != draft else { return }
        if next.text == plain {
            draft = next
            var styled = text
            SempDraftText.style(&styled, mentions: next.mentions)
            if styled != text {
                text.transform(updating: &selection) { SempDraftText.style(&$0, mentions: next.mentions) }
            }
        } else {
            show(next)
        }
        send(.compose(text: next.text, caret: next.caret, mentions: next.mentions))
    }

    func choose(_ suggestion: SempMentionSuggestion, from start: Int) {
        let next = draft.choosing(suggestion, from: start)
        show(next)
        send(.compose(text: next.text, caret: next.caret, mentions: next.mentions))
    }

    /// Lays `next` out in the editor, with its cursor.
    func show(_ next: SempDraft) {
        draft = next
        text = SempDraftText.attributed(next)
        selection = AttributedTextSelection(insertionPoint: SempDraftText.index(at: next.caret, in: text))
    }
}

#Preview {
    SempComposerView(state: SempThreadState(phase: .ready), send: { _ in })
}
