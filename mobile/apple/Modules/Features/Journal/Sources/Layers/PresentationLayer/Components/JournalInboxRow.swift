import CoreKit
import DesignSystem
import SwiftUI

/// An Inbox item captured on the selected day: when, and under it its type, then its text, its attachments by name
/// and where it stands. A tap on an attachment opens it; the one being made ready shows a progress indicator. A tap
/// on the text of a processed item opens what its processing made, which the underlined text tells.
///
/// An item already on the server can be changed: a tap on the time picks another time, a tap on the type another
/// type, and a long press opens the menu that edits the text, adds or removes attachments, or deletes the item. A
/// capture still waiting on the device changes nothing.
struct JournalInboxRow: View {

    // MARK: - Dependencies
    let item: JournalInboxItem
    /// The id of the attachment being made ready to preview.
    let openingAttachment: String?
    @ObservedObject var capture: JournalCaptureViewModel
    let onOpenAttachment: (InboxAttachment) -> Void
    let onOpenTarget: () -> Void

    // MARK: - State
    @State private var choosingTime = false
    @State private var pickedTime = Date.now
    @State private var editingText = false
    @State private var draft = ""
    @State private var confirmingDelete = false
    @State private var picking: CaptureFilePicking?
    /// A picked photo or file whose bytes could not be read, or a scan that could not be kept.
    @State private var unreadable = false

    // MARK: - Body
    var body: some View {
        HStack(alignment: .top, spacing: Theme.Spacing.small) {
            VStack(spacing: 2) {
                timeButton
                typeMenu
            }
            .frame(minWidth: 40)
            VStack(alignment: .leading, spacing: 4) {
                if let text = item.text { textView(text) }
                ForEach(item.attachments) { attachment in
                    attachmentButton(attachment)
                }
                if let status = item.status.message {
                    Text(status).font(.footnote).foregroundStyle(item.status.color)
                }
            }
            Spacer(minLength: 0)
            if changing {
                ProgressView().controlSize(.small)
            } else if item.status == .waiting {
                Image(systemName: "clock")
                    .font(.footnote)
                    .foregroundStyle(item.status.color)
                    .accessibilityLabel(Text("journal.inbox.status.waiting", bundle: .module))
            }
        }
        .contentShape(.rect)
        .contextMenu { if editable { contextMenu } }
        // The row names itself without hiding the identifiers of its time, type and text.
        .accessibilityElement(children: .contain)
        // The types the type menu lists, loaded once for the whole diary as soon as the row can be changed.
        .task(id: editable) { if editable { capture.loadTypes() } }
        .accessibilityIdentifier(JournalIdentifiers.inboxItemPrefix + item.id)
        .alert(Text("journal.inbox.edit.title", bundle: .module), isPresented: $editingText) {
            TextField(text: $draft, axis: .vertical) { Text("journal.capture.placeholder", bundle: .module) }
                .accessibilityIdentifier(JournalIdentifiers.inboxEditText)
            Button(role: .cancel) {} label: { Text("journal.inbox.cancel", bundle: .module) }
            Button(action: saveText) { Text("journal.inbox.save", bundle: .module) }
                .disabled(!canSaveText)
                .accessibilityIdentifier(JournalIdentifiers.inboxEditSave)
        } message: {
            Text("journal.inbox.edit.message", bundle: .module)
        }
        .confirmationDialog(
            Text("journal.inbox.delete.title", bundle: .module),
            isPresented: $confirmingDelete,
            titleVisibility: .visible
        ) {
            Button(role: .destructive) { capture.delete(item.id) } label: {
                Text("journal.inbox.delete", bundle: .module)
            }
            .accessibilityIdentifier(JournalIdentifiers.inboxDeleteConfirm)
        } message: {
            Text("journal.inbox.delete.message", bundle: .module)
        }
        .captureFilePickers(
            $picking,
            onFile: { file, source in capture.attach(file, source: source, to: item.id) },
            onScan: { pages in capture.attachScan(pages, scannedAt: .now, to: item.id) },
            onUnreadable: { unreadable = true }
        )
        .alert(Text("journal.inbox.changeFailed", bundle: .module), isPresented: $unreadable) {
            Button(role: .cancel) {} label: { Text("journal.problem.dismiss", bundle: .module) }
        } message: {
            Text(FailureKind.message(for: .invalidData))
        }
    }
}

// MARK: - Subviews
private extension JournalInboxRow {

    var timeButton: some View {
        Button {
            pickedTime = item.time.flatMap { ClockTime.date(from: $0) } ?? .now
            choosingTime = true
        } label: {
            Text(item.time ?? "").font(.footnote).monospacedDigit().foregroundStyle(Theme.Colors.secondaryText)
        }
        .buttonStyle(.plain)
        .disabled(!editable)
        .accessibilityLabel(Text("journal.inbox.time", bundle: .module))
        .accessibilityValue(Text(verbatim: item.time ?? ""))
        .accessibilityIdentifier(JournalIdentifiers.inboxTimePrefix + item.id)
        .popover(isPresented: $choosingTime) { timePicker }
    }

    /// Hours and minutes on wheels, and the button that moves the item to the time picked.
    var timePicker: some View {
        VStack(spacing: Theme.Spacing.small) {
            DatePicker(selection: $pickedTime, displayedComponents: .hourAndMinute) {
                Text("journal.inbox.time", bundle: .module)
            }
            .clockWheels()
            .labelsHidden()
            .frame(width: 220)
            .accessibilityIdentifier(JournalIdentifiers.inboxTimePicker)
            Button {
                choosingTime = false
                let time = ClockTime.string(from: pickedTime)
                if time != item.time { capture.changeTime(of: item.id, to: time) }
            } label: {
                Text("journal.inbox.save", bundle: .module).frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .accessibilityIdentifier(JournalIdentifiers.inboxTimeSave)
        }
        .padding(Theme.Spacing.medium)
        .presentationCompactAdaptation(.popover)
    }

    /// The type as its emoji; a tap lists the types with the item's own checked, and picking another changes it.
    @ViewBuilder var typeMenu: some View {
        let label = Text(verbatim: item.emoji ?? "+")
        if editable {
            Menu {
                Picker(selection: Binding(get: { item.typeId }, set: changeType)) {
                    ForEach(capture.state.types) { type in
                        Text(verbatim: "\(type.emoji) \(type.label)").tag(String?.some(type.id))
                    }
                } label: {
                    Text("journal.capture.type", bundle: .module)
                }
                .pickerStyle(.inline)
            } label: {
                label
            }
            .accessibilityLabel(Text("journal.capture.type", bundle: .module))
            .accessibilityIdentifier(JournalIdentifiers.inboxTypePrefix + item.id)
        } else {
            label
        }
    }

    /// The text; for a processed item, underlined in the same color, a button that opens what the processing made.
    @ViewBuilder
    func textView(_ text: String) -> some View {
        if item.target != nil {
            Button(action: onOpenTarget) {
                Text(text).underline().foregroundStyle(.primary).multilineTextAlignment(.leading)
            }
            .buttonStyle(.plain)
            .accessibilityHint(Text("journal.inbox.openTarget", bundle: .module))
            .accessibilityIdentifier(JournalIdentifiers.inboxTargetPrefix + item.id)
        } else {
            Text(text)
        }
    }

    @ViewBuilder var contextMenu: some View {
        Button {
            draft = item.text ?? ""
            editingText = true
        } label: {
            Label { Text("journal.inbox.edit", bundle: .module) } icon: { Image(systemName: "pencil") }
        }
        .accessibilityIdentifier(JournalIdentifiers.inboxEditMenu)
        Menu {
            Button { picking = .photo } label: {
                Label { Text("journal.capture.photo", bundle: .module) } icon: { Image(systemName: "photo") }
            }
            Button { picking = .file } label: {
                Label { Text("journal.capture.file", bundle: .module) } icon: { Image(systemName: "doc") }
            }
            if ScanDocument.isScannerSupported {
                Button { picking = .scan } label: {
                    Label { Text("journal.capture.scan", bundle: .module) } icon: {
                        Image(systemName: "doc.viewfinder")
                    }
                }
            }
            if !item.attachments.isEmpty {
                Divider()
                ForEach(item.attachments) { attachment in
                    Button(role: .destructive) { capture.removeAttachment(attachment.id, from: item.id) } label: {
                        Label {
                            Text(
                                String(
                                    format: String(localized: "journal.inbox.removeAttachment", bundle: .module),
                                    attachmentName(attachment)
                                )
                            )
                        } icon: {
                            Image(systemName: "minus.circle")
                        }
                    }
                }
            }
        } label: {
            Label { Text("journal.inbox.attachments", bundle: .module) } icon: { Image(systemName: "paperclip") }
        }
        Divider()
        Button(role: .destructive) { confirmingDelete = true } label: {
            Label { Text("journal.inbox.delete", bundle: .module) } icon: { Image(systemName: "trash") }
        }
        .accessibilityIdentifier(JournalIdentifiers.inboxDeleteMenu)
    }

    func attachmentButton(_ attachment: InboxAttachment) -> some View {
        let opening = openingAttachment == attachment.id
        return Button { onOpenAttachment(attachment) } label: {
            HStack(spacing: 6) {
                Label(attachmentName(attachment), systemImage: "paperclip")
                    .font(.footnote)
                    .foregroundStyle(Theme.Colors.accent)
                if opening {
                    ProgressView()
                        .controlSize(.mini)
                        .accessibilityLabel(Text("journal.attachment.opening", bundle: .module))
                }
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(opening)
        .accessibilityIdentifier(JournalIdentifiers.inboxAttachmentPrefix + attachment.id)
    }

    func attachmentName(_ attachment: InboxAttachment) -> String {
        attachment.name ?? String(localized: "journal.inbox.attachment", bundle: .module)
    }
}

// MARK: - Actions
private extension JournalInboxRow {

    /// An item on the server, with no change of it being written; a capture waiting on the device has no server id.
    var editable: Bool { item.status != .waiting && !changing }

    var changing: Bool { capture.state.changing.contains(item.id) }

    /// A text may be emptied only while the item keeps an attachment.
    var canSaveText: Bool {
        !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !item.attachments.isEmpty
    }

    func saveText() {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard canSaveText, text != item.text else { return }
        capture.editText(of: item.id, to: text)
    }

    func changeType(_ typeId: String?) {
        guard let typeId, typeId != item.typeId else { return }
        capture.changeType(of: item.id, to: typeId)
    }
}

// MARK: - Status
private extension JournalInboxStatus {

    var message: String? {
        switch self {
        case .none, .waiting: nil
        case .pending: String(localized: "journal.inbox.status.pending", bundle: .module)
        case .failed: String(localized: "journal.inbox.status.failed", bundle: .module)
        case .needsClarification: String(localized: "journal.inbox.status.needsClarification", bundle: .module)
        case .proposed: String(localized: "journal.inbox.status.proposed", bundle: .module)
        case .confirmed: String(localized: "journal.inbox.status.confirmed", bundle: .module)
        case .rejected: String(localized: "journal.inbox.status.rejected", bundle: .module)
        case .invalid: String(localized: "journal.inbox.status.invalid", bundle: .module)
        }
    }

    var color: Color {
        switch self {
        case .failed, .invalid, .rejected: Theme.Colors.destructive
        case .proposed, .needsClarification: Theme.Colors.accent
        case .none, .waiting, .pending, .confirmed: Theme.Colors.secondaryText
        }
    }
}

// MARK: - Time picker style
private extension View {

    /// Hours and minutes on wheels on an iPhone or iPad; a Mac has no wheels and edits them in a field.
    @ViewBuilder
    func clockWheels() -> some View {
        #if os(iOS)
            datePickerStyle(.wheel)
        #else
            datePickerStyle(.stepperField)
        #endif
    }
}

// MARK: - Preview
#Preview("Inbox rows") {
    VStack(alignment: .leading, spacing: 12) {
        JournalInboxRow(
            item: JournalInboxItem(
                id: "i", time: "18:02", text: "Faktura za obklady", emoji: "💸", status: .proposed,
                attachments: [
                    InboxAttachment(id: "a1", name: "Faktura.pdf", mediaType: "application/pdf"),
                    InboxAttachment(id: "a2", mediaType: "image/jpeg")
                ]
            ),
            openingAttachment: "a2",
            capture: previewCapture,
            onOpenAttachment: { _ in },
            onOpenTarget: {}
        )
        JournalInboxRow(
            item: JournalInboxItem(
                id: "t", time: "18:05", text: "Objednat obklady", emoji: "✅", status: .confirmed, typeId: "t1",
                target: JournalInboxTarget(itemId: "task1", databaseKey: "tasks")
            ),
            openingAttachment: nil,
            capture: previewCapture,
            onOpenAttachment: { _ in },
            onOpenTarget: {}
        )
        JournalInboxRow(
            item: JournalInboxItem(id: "c", time: "18:10", text: "Zavolat instalatérovi", status: .waiting),
            openingAttachment: nil,
            capture: previewCapture,
            onOpenAttachment: { _ in },
            onOpenTarget: {}
        )
    }
    .padding()
}

@MainActor private let previewCapture = JournalCaptureViewModel(
    model: ScriptedInboxCaptureScreenModel(
        state: InboxCaptureState(types: [InboxCaptureType(id: "t1", label: "Úkol", emoji: "✅")], typesPhase: .ready)
    ),
    onCaptured: {}
)
