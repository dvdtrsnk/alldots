import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// An Inbox item captured on the day: when, its type, its text, its attachments by name and where it stands. A click on
/// an attachment opens it in Quick Look, one on the underlined text of a processed item what its processing made.
///
/// An item already on the server can be changed: a click on the time picks another time, one on the type another type,
/// and the menu of the row edits the text, adds or removes attachments or deletes the item. A capture still waiting on
/// the device changes nothing.
struct JournalInboxRow: View {

    // MARK: - Dependencies
    let item: JournalInboxItem
    @ObservedObject var diary: JournalStore
    @ObservedObject var capture: JournalCaptureStore
    @Environment(\.macNavigator)
    private var navigator

    // MARK: - State
    @State private var isHovering = false
    @State private var isDropTarget = false
    @State private var isPickingTime = false
    @State private var isEditing = false
    /// What was typed into the text and is not written yet.
    @State private var typed: String?
    @State private var isConfirmingDelete = false
    @State private var picking: CaptureFilePicking?
    @State private var problem: CaptureFileProblem?

    // MARK: - Body
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            timeButton
            typeMenu
            VStack(alignment: .leading, spacing: 3) {
                if let text = item.text, !text.isEmpty { textView(text) }
                if !item.attachments.isEmpty { attachments }
                if let status = item.status.message {
                    Text(verbatim: status).font(MacTypography.caption).foregroundStyle(item.status.color)
                }
            }
            .padding(.vertical, 6)
            .macPopover(isPresented: $isEditing, width: 360) {
                JournalInboxTextForm(
                    mayBeEmpty: !item.attachments.isEmpty,
                    text: Binding(get: { typed ?? item.text ?? "" }, set: { typed = $0 }),
                    onEnd: endEditing
                )
            }
            .onChange(of: item.text) { if !isEditing { typed = nil } }
            Spacer(minLength: MacMetrics.Spacing.small)
            moreMenu
        }
        .padding(.horizontal, MacMetrics.Spacing.small)
        .frame(minHeight: MacMetrics.tallRowHeight)
        .macRow()
        .journalDropTarget(isDropTarget, radius: MacMetrics.Radius.row)
        .macHover($isHovering)
        .contextMenu { if isEditable { menu } }
        .onDrop(of: isEditable ? CaptureFile.droppedTypes : [], isTargeted: $isDropTarget) { providers in
            guard let provider = providers.first, providers.count == 1 else { return false }
            Task {
                take(await Result.reading { () throws(CaptureFileProblem) in try await CaptureFile.read(provider) })
            }
            return true
        }
        .captureFilePickers($picking) { take($0) }
        // The types the type menu lists, loaded once for the whole diary as soon as a row can be changed.
        .task(id: isEditable) { if isEditable { capture.send(.loadTypes) } }
        .alert(
            Text("journal.inbox.changeFailed", bundle: .module),
            isPresented: Binding(get: { problem != nil }, set: { if !$0 { problem = nil } }),
            presenting: problem
        ) { _ in
            Button {} label: { Text("journal.problem.dismiss", bundle: .module) }
        } message: {
            Text(verbatim: $0.message)
        }
        .confirmationDialog(Text("journal.inbox.delete.title", bundle: .module), isPresented: $isConfirmingDelete) {
            Button(role: .destructive) { capture.write(.deleteItem(itemId: item.id)) } label: {
                Text("journal.inbox.delete", bundle: .module)
            }
            .accessibilityIdentifier(MacJournalIdentifiers.inboxDeleteConfirm)
            Button(role: .cancel) {} label: { Text("journal.inbox.cancel", bundle: .module) }
        } message: {
            Text("journal.inbox.delete.message", bundle: .module)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacJournalIdentifiers.inboxItemPrefix + item.id)
    }
}

// MARK: - Subviews
private extension JournalInboxRow {

    var timeButton: some View {
        Button { isPickingTime = true } label: {
            Text(verbatim: item.time ?? "")
                .font(MacTypography.caption)
                .monospacedDigit()
                .foregroundStyle(.secondary)
                .frame(width: 38, height: 22)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .background(
            Color.primary.opacity(isPickingTime ? MacMetrics.Fill.selected : 0),
            in: .rect(cornerRadius: MacMetrics.Radius.small)
        )
        .disabled(!isEditable)
        .accessibilityLabel(Text("journal.inbox.time", bundle: .module))
        .accessibilityValue(Text(verbatim: item.time ?? ""))
        .accessibilityIdentifier(MacJournalIdentifiers.inboxTimePrefix + item.id)
        .macPopover(isPresented: $isPickingTime, width: 190) {
            JournalInboxTimeForm(time: item.time) { time in
                isPickingTime = false
                if time != item.time { capture.write(.changeTime(itemId: item.id, time: time)) }
            }
        }
    }

    /// The type as its emoji; a click lists the types with the item's own checked, unless the item cannot be changed.
    @ViewBuilder var typeMenu: some View {
        Group {
            if isEditable { typePicker } else { typeEmoji.frame(width: 26, height: 26) }
        }
        .macHelp(Text("journal.capture.type", bundle: .module))
        .accessibilityValue(typeName)
        .accessibilityIdentifier(MacJournalIdentifiers.inboxTypePrefix + item.id)
    }

    @ViewBuilder var typeEmoji: some View {
        if let emoji = item.emoji {
            Text(verbatim: emoji).font(.system(size: 13, weight: .medium))
        } else {
            Image(systemName: "plus").foregroundStyle(.tertiary)
        }
    }

    var typePicker: some View {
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
            typeEmoji
        }
        .menuStyle(.button)
        .buttonStyle(.macIcon)
        .menuIndicator(.hidden)
        .fixedSize()
    }

    var typeName: Text {
        capture.state.types.first { $0.id == item.typeId }.map { Text(verbatim: $0.label) }
            ?? Text("journal.capture.noType", bundle: .module)
    }

    @ViewBuilder
    func textView(_ text: String) -> some View {
        if let target = item.target {
            Button { navigator.follow(.item(id: target.itemId, databaseKey: target.databaseKey)) } label: {
                Text(verbatim: text)
                    .underline(color: .secondary)
                    .font(MacTypography.body)
                    .multilineTextAlignment(.leading)
            }
            .buttonStyle(.plain)
            .pointerStyle(.link)
            .help(Text("journal.inbox.openTarget", bundle: .module))
            .accessibilityIdentifier(MacJournalIdentifiers.inboxTargetPrefix + item.id)
        } else {
            Text(verbatim: text)
                .font(MacTypography.body)
                .fixedSize(horizontal: false, vertical: true)
                .onTapGesture(count: 2) { if isEditable { isEditing = true } }
        }
    }

    var attachments: some View {
        VStack(alignment: .leading, spacing: 3) {
            ForEach(item.attachments) { attachment in
                Button {
                    diary.send(.openAttachment(entryId: item.id, attachmentId: attachment.id))
                } label: {
                    HStack(spacing: 5) {
                        if diary.state.attachment?.openingId == attachment.id {
                            ProgressView().controlSize(.mini)
                        } else {
                            Image(systemName: "paperclip").font(.system(size: 11))
                        }
                        Text(verbatim: attachment.title).lineLimit(1).truncationMode(.middle)
                    }
                    .font(MacTypography.body)
                    .foregroundStyle(Theme.Colors.appAccent)
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .pointerStyle(.link)
                .help(attachment.title)
                .accessibilityIdentifier(MacJournalIdentifiers.inboxAttachmentPrefix + attachment.id)
            }
        }
    }

    // MARK: Menus
    @ViewBuilder var moreMenu: some View {
        if isChanging {
            ProgressView().controlSize(.small).frame(width: 26, height: 26)
        } else if item.status == .waiting {
            Image(systemName: "clock").font(MacTypography.caption).foregroundStyle(.secondary).frame(width: 26)
                // The row says it in words.
                .accessibilityHidden(true)
        } else {
            Menu { menu } label: { Image(systemName: "ellipsis") }
                .menuStyle(.button)
                .buttonStyle(.macIcon)
                .menuIndicator(.hidden)
                .fixedSize()
                // Never quite gone, which would take it from VoiceOver too.
                .opacity(isHovering ? 1 : 0.01)
                .macHelp(Text("journal.inbox.more", bundle: .module))
                .accessibilityIdentifier(MacJournalIdentifiers.inboxMenuPrefix + item.id)
        }
    }

    @ViewBuilder var menu: some View {
        Button { isEditing = true } label: {
            Label { Text("journal.inbox.edit", bundle: .module) } icon: { Image(systemName: "pencil") }
        }
        Menu {
            CapturePickerButtons(picking: $picking)
            if !item.attachments.isEmpty { Divider() }
            ForEach(item.attachments) { attachment in
                Button(role: .destructive) {
                    capture.write(.removeItemAttachment(itemId: item.id, attachmentId: attachment.id))
                } label: {
                    Label {
                        Text(verbatim: String(
                            format: String(localized: "journal.inbox.removeAttachment", bundle: .module),
                            locale: .current, attachment.title
                        ))
                    } icon: { Image(systemName: "minus.circle") }
                }
            }
        } label: {
            Label { Text("journal.inbox.attachments", bundle: .module) } icon: { Image(systemName: "paperclip") }
        }
        Divider()
        Button(role: .destructive) { isConfirmingDelete = true } label: {
            Label { Text("journal.inbox.delete", bundle: .module) } icon: { Image(systemName: "trash") }
        }
    }
}

// MARK: - Actions
private extension JournalInboxRow {

    /// An item on the server, with no change of it being written; a capture waiting on the device has no server id.
    var isEditable: Bool { item.status != .waiting && !isChanging }

    var isChanging: Bool { capture.state.changing.contains(item.id) }

    func changeType(_ typeId: String?) {
        guard let typeId, typeId != item.typeId else { return }
        capture.write(.changeType(itemId: item.id, typeId: typeId))
    }

    /// The typed text stays until the item has it: a refused change is there again when the text is edited next.
    func endEditing(with text: String?) {
        isEditing = false
        guard let text, text != item.text else {
            typed = nil
            return
        }
        typed = text
        capture.write(.editText(itemId: item.id, text: text))
    }

    func take(_ result: Result<CaptureFile, CaptureFileProblem>) {
        switch result {
        case .success(let file): capture.attach(file, to: item.id)
        case .failure(let problem): self.problem = problem
        }
    }
}

// MARK: - Drop target
extension View {

    /// Marks this view, a shape with corners of `radius`, while a file is held over it.
    func journalDropTarget(_ isTargeted: Bool, radius: CGFloat) -> some View {
        overlay {
            if isTargeted {
                RoundedRectangle(cornerRadius: radius)
                    .fill(Theme.Colors.appAccent.opacity(0.08))
                    .strokeBorder(Theme.Colors.appAccent, lineWidth: 2)
                    .allowsHitTesting(false)
            }
        }
    }
}

// MARK: - Title
private extension InboxAttachment {

    var title: String { name ?? String(localized: "journal.inbox.attachment", bundle: .module) }
}
