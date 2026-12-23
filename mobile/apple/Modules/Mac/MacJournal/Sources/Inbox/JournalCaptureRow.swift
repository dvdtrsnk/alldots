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
    @State private var isFieldDropTarget = false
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
                .accessibilityLabel(Text("journal.capture.placeholder", bundle: .module))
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
                .strokeBorder(border, lineWidth: isTargeted ? 1.5 : 1)
        }
        .animation(MacMetrics.animation, value: isWriting)
        .animation(MacMetrics.animation, value: isTargeted)
        .contentShape(.rect)
        .onTapGesture { isWriting = true }
        .overlay { CaptureDropCatcher(isTargeted: $isFieldDropTarget, onDrop: paste) }
    }

    var isTargeted: Bool { isDropTarget || isFieldDropTarget }

    var border: Color {
        if isTargeted { return Theme.Colors.appAccent }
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
        .disabled(capture.state.sending)
        .macHelp(Text("journal.capture.type", bundle: .module))
        .accessibilityValue(
            pickedType.map { Text(verbatim: $0.label) } ?? Text("journal.capture.noType", bundle: .module)
        )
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
        case .problem(let problem): problem.message
        }
        return Text(verbatim: text)
            .font(MacTypography.caption)
            .foregroundStyle(notice == .oneFile ? Color.secondary : Theme.Colors.destructive)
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
        draft.submitted = draft.text
        capture.write(.submit(text: draft.text, day: day, time: ClockTime.string(from: .now)))
    }

    func take(_ result: Result<CaptureFile, CaptureFileProblem>) {
        switch result {
        case .success(let file):
            draft.notice = nil
            capture.attach(file, holdingIn: draft)
        case .failure(let problem): draft.notice = .problem(problem)
        }
        isWriting = true
    }

    func paste(_ paste: CapturePaste) {
        Task {
            take(await Result.reading { () throws(CaptureFileProblem) in
                switch paste {
                case .picture(let data):
                    try CaptureFile.picture(data, named: CaptureFile.pictureName, source: .files)
                case .files(let urls): try await CaptureFile.read(urls[0])
                }
            })
            if case .files(let urls) = paste, urls.count > 1, draft.notice == nil { draft.notice = .oneFile }
        }
    }
}

// MARK: - Message
extension CaptureFileProblem {

    var message: String {
        switch self {
        case .unreadable: FailureKind?.some(.invalidData).macMessage
        case .unsupported: String(localized: "journal.capture.unsupported", bundle: .module)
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

// MARK: - Drop
/// Takes files dropped on the capture row before the text in it does, which would write their paths. Clicks go through.
private struct CaptureDropCatcher: NSViewRepresentable {

    @Binding var isTargeted: Bool
    let onDrop: @MainActor (CapturePaste) -> Void

    func makeNSView(context: Context) -> CaptureDropView {
        let view = CaptureDropView()
        view.registerForDraggedTypes([.fileURL, .png, .tiff])
        return view
    }

    func updateNSView(_ view: CaptureDropView, context: Context) {
        view.onTarget = { isTargeted = $0 }
        view.onDrop = onDrop
    }
}

private final class CaptureDropView: NSView {

    var onTarget: @MainActor (Bool) -> Void = { _ in }
    var onDrop: @MainActor (CapturePaste) -> Void = { _ in }

    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    override func draggingEntered(_ sender: any NSDraggingInfo) -> NSDragOperation {
        guard CapturePaste(sender.draggingPasteboard) != nil else { return [] }
        onTarget(true)
        return .copy
    }

    override func draggingExited(_ sender: (any NSDraggingInfo)?) { onTarget(false) }

    override func draggingEnded(_ sender: any NSDraggingInfo) { onTarget(false) }

    override func performDragOperation(_ sender: any NSDraggingInfo) -> Bool {
        guard let dropped = CapturePaste(sender.draggingPasteboard) else { return false }
        onDrop(dropped)
        return true
    }
}
