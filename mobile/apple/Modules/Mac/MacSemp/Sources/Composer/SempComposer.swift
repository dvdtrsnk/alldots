import CoreKit
import DesignSystem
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
    @Environment(\.macSempObjects)
    private var objects

    // MARK: - Properties
    @State private var recall = SempRecall()
    @State private var recalled: String?
    @State private var isFocused = false
    @State private var dictationFocus = 0

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if !state.attachments.isEmpty { attachments }
            SempField(
                text: $draft, placeholder: placeholder, identifier: MacSempIdentifiers.composerField,
                fontSize: SempStyle.textSize, focus: focus + dictationFocus, onKey: take
            ) { isFocused = $0 }
                .padding(.horizontal, 4)
            tools
        }
        .padding(.horizontal, 10)
        .padding(.top, 10)
        .padding(.bottom, 7)
        .background(Color(light: 0xFFFFFF, dark: 0x1F2023), in: .rect(cornerRadius: 14))
        .overlay {
            RoundedRectangle(cornerRadius: 14).strokeBorder(Color.primary.opacity(isFocused ? 0.2 : 0.11))
        }
        .shadow(color: .black.opacity(0.05), radius: 6, y: 2)
        .onChange(of: draft) { _, text in
            if text != recalled { recall.settle() }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacSempIdentifiers.composer)
    }
}

// MARK: - Subviews
private extension SempComposer {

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
            if state.canAttach, let objects {
                SempSubjectButton(objects: objects, attached: state.attachments, attach: attach)
            }
            Spacer(minLength: 4)
            Button(action: dictate) { Image(systemName: "mic") }
                .buttonStyle(.macIcon)
                .macHelp(Text("semp.composer.dictate", bundle: .module))
                .accessibilityIdentifier(MacSempIdentifiers.dictate)
            Button(action: submit) {
                Image(systemName: "arrow.up")
                    .font(.system(size: 12, weight: .bold))
                    .foregroundStyle(canSend ? AnyShapeStyle(.white) : AnyShapeStyle(.tertiary))
                    .frame(width: 26, height: 26)
                    .background(canSend ? Theme.Colors.appAccent : Color.primary.opacity(0.07), in: Circle())
                    .contentShape(Circle())
            }
            .buttonStyle(.plain)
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

    var canSend: Bool {
        !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !state.sending
    }

    var sent: [String] { state.entries.filter { $0.role == .user }.compactMap(\.text) }

    func submit() {
        guard canSend else { return }
        send(.send(draft))
        recall.settle()
        draft = ""
    }

    func take(_ key: SempField.Key) -> Bool {
        switch key {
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
        draft = text
    }

    /// Starts the dictation of the system in the field, as Edit > Start Dictation does.
    func dictate() {
        dictationFocus += 1
        Task { @MainActor in NSApp.sendAction(Selector(("startDictation:")), to: nil, from: nil) }
    }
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
            .buttonStyle(.macQuiet)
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

    private func isAttached(_ subject: SempTarget) -> Bool {
        let id = subject.itemId ?? subject.mailThreadId ?? subject.runId
        guard let id else { return true }
        return attached.contains { $0.id.hasSuffix(":" + id) }
    }
}
