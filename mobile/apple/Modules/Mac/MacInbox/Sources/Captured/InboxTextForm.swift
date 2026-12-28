import MacKit
import SwiftUI

/// The captured text in a popover, with what a change of it does. ⌘Return saves it. What is typed stays with the desk
/// until it is saved or given up, so a click beside the popover loses nothing.
struct InboxTextForm: View {

    // MARK: - Dependencies
    let edit: InboxDesk.SourceEdit
    let desk: InboxDesk
    @State private var text: String
    @FocusState private var isFocused: Bool

    // MARK: - Init
    init(edit: InboxDesk.SourceEdit, desk: InboxDesk) {
        self.edit = edit
        self.desk = desk
        _text = State(initialValue: desk.draft(of: edit))
    }

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: MacMetrics.Spacing.small) {
            Text("inbox.item.edit.title", bundle: .module).font(MacTypography.bodyStrong)
            TextEditor(text: $text)
                .font(.system(size: 13.5))
                .scrollContentBackground(.hidden)
                .focused($isFocused)
                .macInitialFocus($isFocused)
                .frame(minHeight: 84, maxHeight: 260)
                .fixedSize(horizontal: false, vertical: true)
                .padding(6)
                .background(
                    Color.primary.opacity(MacMetrics.Fill.hover), in: .rect(cornerRadius: MacMetrics.Radius.small)
                )
                .accessibilityIdentifier(MacInboxIdentifiers.itemEditText)
                .onChange(of: text) { _, text in desk.write(text, in: edit) }
            Text("inbox.item.edit.message", bundle: .module)
                .font(MacTypography.caption)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            HStack {
                Spacer()
                Button { desk.end(edit, saving: nil) } label: { Text("inbox.cancel", bundle: .module) }
                    .macButton(.quiet)
                    .keyboardShortcut(.cancelAction)
                Button { desk.end(edit, saving: trimmed) } label: { Text("inbox.save", bundle: .module) }
                    .macButton(.primary)
                    .keyboardShortcut(.return, modifiers: .command)
                    // An item needs a text or an attachment.
                    .disabled(trimmed.isEmpty && !edit.hasAttachments)
                    .accessibilityIdentifier(MacInboxIdentifiers.itemEditSave)
            }
        }
        .padding(MacMetrics.Spacing.medium)
    }

    private var trimmed: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }
}
