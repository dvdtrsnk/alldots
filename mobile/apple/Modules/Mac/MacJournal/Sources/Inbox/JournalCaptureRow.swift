import AppKit
import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The field under today's Inbox items that writes something down into the Inbox: a type picked from a menu, a text and
/// a photo or a file, picked, dropped or pasted. Return sends it; a capture that went through clears it and leaves the
/// cursor there for the next one.
struct JournalCaptureRow: View {

    // MARK: - Dependencies
    @ObservedObject var capture: JournalCaptureStore
    @ObservedObject var draft: JournalCaptureDraft
    /// The day the capture is written on, `YYYY-MM-DD`.
    let day: String
    let isDropTarget: Bool
    let isInView: Bool

    // MARK: - State
    @State private var picking: CaptureFilePicking?
    @FocusState private var isWriting: Bool

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            field
            if let notice = draft.notice { noticeText(notice) }
        }
        .captureFilePickers($picking) { file in take(file) }
        .background { CapturePasteReader(isEnabled: isWriting && isInView) { paste($0) } }
        .task { capture.send(.loadTypes) }
    }
}

// MARK: - Subviews
private extension JournalCaptureRow {

    var field: some View {
        VStack(alignment: .leading, spacing: MacMetrics.Spacing.tiny) {
            if let attachment = capture.state.attachment { attachmentChip(attachment) }
            HStack(alignment: .firstTextBaseline, spacing: MacMetrics.Spacing.tiny) {
                typeMenu
                TextField(text: $draft.text, axis: .vertical) {
                    Text("journal.capture.placeholder", bundle: .module)
                }
                .textFieldStyle(.plain)
                .font(.system(size: 13.5))
                .lineLimit(1...8)
                .focused($isWriting)
                .onSubmit(send)
                .accessibilityIdentifier(MacJournalIdentifiers.captureText)
                attachMenu
                sendButton
            }
        }
        .padding(.horizontal, 6)
        .padding(.vertical, 4)
        .background(Color.primary.opacity(isWriting ? 0.05 : 0.035), in: .rect(cornerRadius: MacMetrics.Radius.medium))
        .overlay {
            RoundedRectangle(cornerRadius: MacMetrics.Radius.medium)
                .strokeBorder(border, lineWidth: isDropTarget ? 1.5 : 1)
        }
        .animation(MacMetrics.animation, value: isWriting)
        .animation(MacMetrics.animation, value: isDropTarget)
        .contentShape(.rect)
        .onTapGesture { isWriting = true }
    }

    var border: Color {
        if isDropTarget { return Theme.Colors.appAccent }
        return Color.primary.opacity(isWriting ? 0.16 : 0.07)
    }

    var typeMenu: some View {
        Menu {
            Picker(selection: Binding(
                get: { capture.state.typeId },
                set: { capture.send(.pickType($0)) }
            )) {
                Text("journal.capture.noType", bundle: .module).tag(String?.none)
                ForEach(capture.state.types) { type in
                    Text(verbatim: "\(type.emoji) \(type.label)").tag(String?.some(type.id))
                }
            } label: {
                Text("journal.capture.type", bundle: .module)
            }
            .pickerStyle(.inline)
        } label: {
            if let emoji = pickedType?.emoji {
                Text(verbatim: emoji)
            } else {
                Image(systemName: "tray")
            }
        }
        .captureMenu()
        .macHelp(Text("journal.capture.type", bundle: .module))
        .accessibilityValue(Text(verbatim: pickedType?.label ?? ""))
        .accessibilityIdentifier(MacJournalIdentifiers.captureType)
    }

    var attachMenu: some View {
        Menu { CapturePickerButtons(picking: $picking) } label: { Image(systemName: "paperclip") }
            .captureMenu()
            .disabled(capture.state.sending)
            .macHelp(Text("journal.capture.attach", bundle: .module))
            .accessibilityIdentifier(MacJournalIdentifiers.captureAttach)
    }

    var sendButton: some View {
        Button(action: send) {
            Image(systemName: "arrow.up.circle.fill")
                .font(.system(size: 17))
                .foregroundStyle(canSend ? AnyShapeStyle(Theme.Colors.appAccent) : AnyShapeStyle(.quaternary))
                .frame(width: 24, height: 24)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(!canSend || capture.state.sending)
        .macHelp(Text("journal.capture.send", bundle: .module))
        .accessibilityIdentifier(MacJournalIdentifiers.captureSend)
    }

    func attachmentChip(_ attachment: InboxCaptureAttachment) -> some View {
        HStack(spacing: 6) {
            Image(systemName: attachment.mimeType.hasPrefix("image/") ? "photo" : "doc").foregroundStyle(.secondary)
            Text(verbatim: attachment.filename).lineLimit(1).truncationMode(.middle).help(attachment.filename)
            Text(Int64(attachment.byteSize), format: .byteCount(style: .file)).foregroundStyle(.secondary).fixedSize()
            Button { capture.send(.removeAttachment) } label: { Image(systemName: "xmark.circle.fill") }
                .buttonStyle(.plain)
                .foregroundStyle(.secondary)
                .macHelp(Text("journal.capture.remove", bundle: .module))
                .accessibilityIdentifier(MacJournalIdentifiers.captureRemove)
        }
        .font(MacTypography.body)
        .padding(.horizontal, MacMetrics.Spacing.small)
        .padding(.vertical, 4)
        .background(Color.primary.opacity(0.06), in: .rect(cornerRadius: MacMetrics.Radius.small))
        .frame(maxWidth: 420, alignment: .leading)
        .fixedSize(horizontal: false, vertical: true)
        .padding(2)
    }

    func noticeText(_ notice: JournalCaptureDraft.Notice) -> some View {
        let text = switch notice {
        case .oneFile: String(localized: "journal.capture.oneFile", bundle: .module)
        case .unreadable: FailureKind?.some(.invalidData).macMessage
        }
        return Text(verbatim: text)
            .font(MacTypography.caption)
            .foregroundStyle(notice == .unreadable ? Theme.Colors.destructive : Color.secondary)
            .padding(.leading, MacMetrics.Spacing.small)
    }

    var pickedType: InboxCaptureType? {
        capture.state.types.first { $0.id == capture.state.typeId }
    }

    var canSend: Bool {
        !draft.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || capture.state.attachment != nil
    }
}

// MARK: - Actions
private extension JournalCaptureRow {

    func send() {
        // The field gives its focus up when Return submits it.
        isWriting = true
        guard canSend, !capture.state.sending else { return }
        draft.notice = nil
        capture.send(.submit(text: draft.text, day: day, time: ClockTime.string(from: .now)))
    }

    func take(_ file: CaptureFile?) {
        draft.notice = file == nil ? .unreadable : nil
        if let file { capture.attach(file) }
        isWriting = true
    }

    func paste(_ paste: CapturePaste) {
        switch paste {
        case .picture(let data, let type):
            take(CaptureFile.picture(data, type: type, time: ClockTime.string(from: .now), source: .files))
        case .files(let urls):
            guard let url = urls.first else { return }
            Task {
                take(try? await CaptureFile.read(url))
                if urls.count > 1 { draft.notice = .oneFile }
            }
        }
    }
}

// MARK: - Menu
private extension View {

    /// A menu of the capture row: one symbol that fills under the pointer.
    func captureMenu() -> some View {
        menuStyle(.button).buttonStyle(.macIcon).menuIndicator(.hidden).fixedSize()
    }
}

// MARK: - Paste
/// Sees ⌘V before the text field, which would paste the name of a copied file.
private struct CapturePasteReader: NSViewRepresentable {

    let isEnabled: Bool
    let onPaste: @MainActor (CapturePaste) -> Void

    func makeNSView(context: Context) -> CapturePasteView { CapturePasteView() }

    func updateNSView(_ view: CapturePasteView, context: Context) { view.onPaste = isEnabled ? onPaste : nil }
}

private final class CapturePasteView: NSView {

    var onPaste: (@MainActor (CapturePaste) -> Void)?

    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        let flags = event.modifierFlags.intersection([.command, .shift, .option, .control])
        guard let onPaste, flags == .command, event.charactersIgnoringModifiers == "v",
              let paste = CapturePaste(.general) else { return super.performKeyEquivalent(with: event) }
        onPaste(paste)
        return true
    }
}
