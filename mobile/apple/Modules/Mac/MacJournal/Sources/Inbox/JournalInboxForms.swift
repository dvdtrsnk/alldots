import CoreKit
import MacKit
import SwiftUI

/// The time of an Inbox item, in a popover; Return saves it.
struct JournalInboxTimeForm: View {

    // MARK: - Dependencies
    /// Called with the time picked, `HH:mm`.
    let onSave: (String) -> Void
    @State private var time: Date
    @FocusState private var isFocused: Bool

    // MARK: - Init
    init(time: String?, onSave: @escaping (String) -> Void) {
        self.onSave = onSave
        _time = State(initialValue: time.flatMap { ClockTime.date(from: $0) } ?? .now)
    }

    // MARK: - Body
    var body: some View {
        HStack {
            DatePicker(selection: $time, displayedComponents: .hourAndMinute) {
                Text("journal.inbox.time", bundle: .module)
            }
            .labelsHidden()
            .datePickerStyle(.stepperField)
            .focused($isFocused)
            .accessibilityIdentifier(MacJournalIdentifiers.inboxTimePicker)
            Spacer()
            Button { onSave(ClockTime.string(from: time)) } label: { Text("journal.inbox.save", bundle: .module) }
                .buttonStyle(.macPrimary)
                .keyboardShortcut(.defaultAction)
                .accessibilityIdentifier(MacJournalIdentifiers.inboxTimeSave)
        }
        .padding(MacMetrics.Spacing.medium)
        .onAppear { isFocused = true }
    }
}

/// The text of an Inbox item, in a popover, with what a change of it does. ⌘Return saves it.
struct JournalInboxTextForm: View {

    // MARK: - Dependencies
    /// Whether the text may be emptied: an item needs a text or an attachment.
    let mayBeEmpty: Bool
    /// The row keeps what is typed, so that a popover closed by a click beside it, or a refused change, loses none.
    @Binding var text: String
    /// Called with the new text, or nil when the person gave up.
    let onEnd: (String?) -> Void
    @FocusState private var isFocused: Bool

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: MacMetrics.Spacing.small) {
            Text("journal.inbox.edit.title", bundle: .module).font(MacTypography.bodyStrong)
            TextEditor(text: $text)
                .font(MacTypography.body)
                .scrollContentBackground(.hidden)
                .focused($isFocused)
                .frame(minHeight: 72, maxHeight: 220)
                .fixedSize(horizontal: false, vertical: true)
                .padding(6)
                .background(
                    Color.primary.opacity(MacMetrics.Fill.hover), in: .rect(cornerRadius: MacMetrics.Radius.small)
                )
                .accessibilityIdentifier(MacJournalIdentifiers.inboxEditText)
            Text("journal.inbox.edit.message", bundle: .module)
                .font(MacTypography.caption)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            HStack {
                Spacer()
                Button { onEnd(nil) } label: { Text("journal.inbox.cancel", bundle: .module) }
                    .buttonStyle(.macQuiet)
                    .keyboardShortcut(.cancelAction)
                Button { onEnd(trimmed) } label: { Text("journal.inbox.save", bundle: .module) }
                    .buttonStyle(.macPrimary)
                    .keyboardShortcut(.return, modifiers: .command)
                    .disabled(trimmed.isEmpty && !mayBeEmpty)
                    .accessibilityIdentifier(MacJournalIdentifiers.inboxEditSave)
            }
        }
        .padding(MacMetrics.Spacing.medium)
        .onAppear { isFocused = true }
    }

    private var trimmed: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }
}
