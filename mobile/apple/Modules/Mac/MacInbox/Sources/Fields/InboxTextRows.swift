import CoreKit
import DesignSystem
import MacKit
import MacNotes
import SwiftUI

/// A short text, which wraps when it is long. What is typed waits in the drafts until Return, or until the field loses
/// the keyboard.
struct InboxTextRow: View {

    // MARK: - Dependencies
    let cardId: String
    let field: InboxField
    @ObservedObject var drafts: InboxDrafts
    let focus: FocusState<String?>.Binding

    // MARK: - Body
    var body: some View {
        InboxFieldRow(field: field) {
            TextField(text: text, axis: .vertical) { Text(verbatim: field.placeholder ?? "") }
                .textFieldStyle(.plain)
                .font(.system(size: 13.5))
                .lineLimit(1...6)
                .focused(focus, equals: field.key)
                .onSubmit {
                    drafts.commit(field, of: cardId)
                    focus.wrappedValue = nil
                }
                .accessibilityLabel(Text(verbatim: field.title))
                .padding(.vertical, 5)
                .inboxValue(isActive: focus.wrappedValue == field.key)
        }
        .onChange(of: focus.wrappedValue) { old, new in
            if old == field.key, new != field.key { drafts.commit(field, of: cardId) }
        }
    }

    private var text: Binding<String> {
        Binding(get: { drafts.text(of: field, in: cardId) }, set: { drafts.write($0, in: field, of: cardId) })
    }
}

/// A longer text in Markdown under its label.
struct InboxAreaRow: View {

    // MARK: - Dependencies
    let cardId: String
    let field: InboxField
    @ObservedObject var drafts: InboxDrafts
    let focus: FocusState<String?>.Binding

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            InboxFieldLabel(field: field).frame(minHeight: 28)
            TextEditor(text: Binding(
                get: { drafts.text(of: field, in: cardId) },
                set: { drafts.write($0, in: field, of: cardId) }
            ))
            .font(.system(size: 13.5))
            .lineSpacing(2)
            .scrollContentBackground(.hidden)
            .focused(focus, equals: field.key)
            .frame(minHeight: 84, maxHeight: 360)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityLabel(Text(verbatim: field.title))
            .inboxWriting(isActive: focus.wrappedValue == field.key)
        }
        .onChange(of: focus.wrappedValue) { old, new in
            if old == field.key, new != field.key { drafts.commit(field, of: cardId) }
        }
    }
}

/// The content a card writes into a page, in the note editor under its label; each change goes to the card's field as
/// Markdown.
struct InboxPageRow: View {

    // MARK: - Dependencies
    let cardId: String
    let field: InboxField
    @ObservedObject var desk: InboxDesk
    let models: any ScreenModelFactory

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            InboxFieldLabel(field: field).frame(minHeight: 28)
            InboxPageEditor(cardId: cardId, field: field, desk: desk, note: desk.note, models: models)
                .id(cardId)
        }
    }
}

private struct InboxPageEditor: View {

    // MARK: - Dependencies
    let cardId: String
    let field: InboxField
    let desk: InboxDesk
    @ObservedObject var note: MacNoteFocus
    let models: any ScreenModelFactory

    // MARK: - Body
    var body: some View {
        MacNoteView(
            source: .text(field.text),
            models: models,
            minHeight: 84,
            bodySize: 14,
            showsHandles: false,
            focus: note,
            text: field.text
        ) { desk.write(note: $0, in: field, of: cardId) }
            .inboxWriting(isActive: note.isEditing)
    }
}

/// A secret, such as the key of an MCP server. It is shown as dots, kept by the shared ViewModel only until the card is
/// approved, and never written to the proposal.
struct InboxSecretRow: View {

    // MARK: - Dependencies
    let cardId: String
    let field: InboxField
    let drafts: InboxDrafts
    let focus: FocusState<String?>.Binding
    @State private var secret = ""

    // MARK: - Body
    var body: some View {
        InboxFieldRow(field: field) {
            HStack(spacing: 6) {
                SecureField(text: $secret) { Text(verbatim: field.placeholder ?? "") }
                    .textFieldStyle(.plain)
                    .font(.system(size: 13.5))
                    .focused(focus, equals: field.key)
                    .onChange(of: secret) { _, secret in drafts.write(secret, in: field, of: cardId) }
                    .onSubmit {
                        drafts.commit(field, of: cardId)
                        focus.wrappedValue = nil
                    }
                    .accessibilityLabel(Text(verbatim: field.title))
                if field.flag {
                    Image(systemName: "lock.fill").foregroundStyle(.secondary).accessibilityHidden(true)
                }
            }
            .inboxValue(isActive: focus.wrappedValue == field.key)
        }
        .onChange(of: focus.wrappedValue) { old, new in
            if old == field.key, new != field.key { drafts.commit(field, of: cardId) }
        }
    }
}

// MARK: - Writing
private extension View {

    /// The frame of a larger text to write in.
    func inboxWriting(isActive: Bool) -> some View {
        padding(.horizontal, 12)
            .padding(.vertical, 9)
            .background(MacColors.floating, in: .rect(cornerRadius: MacMetrics.Radius.medium))
            .overlay {
                RoundedRectangle(cornerRadius: MacMetrics.Radius.medium)
                    .strokeBorder(Color.primary.opacity(isActive ? 0.24 : 0.11))
                    .allowsHitTesting(false)
            }
    }
}
