import AppKit
import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// Writes something down into the Inbox: a text, its type and a picture or a file, picked, dropped or pasted. Return
/// sends it and ⇧Return starts a new line. The field takes no text while its capture is on its way; one that went
/// through clears it, and the caret is there again.
struct InboxCaptureField: View {

    // MARK: - Style
    enum Style {

        /// The field over the list.
        case box
        /// The panel of a new capture, which has the field to itself.
        case panel
    }

    // MARK: - Dependencies
    @ObservedObject var capture: InboxCaptureStore
    @ObservedObject var draft: InboxCaptureDraft
    let style: Style
    /// Whether files are held over a larger part of the page that takes them too.
    var isDropTarget = false
    /// Tells whether the caret is in the field, or comes back to it once the capture on its way ended.
    var onWriting: (Bool) -> Void = { _ in }

    // MARK: - State
    @State private var picking: CaptureFilePicking?
    @State private var isFieldDropTarget = false
    /// Whether the caret comes back to the field once its capture ended, which closed the field meanwhile.
    @State private var holdsCaret = false
    @FocusState private var isWriting: Bool

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: MacMetrics.Spacing.tiny) {
            field
            // Sending clears the notice, so one that is there is newer than the failure.
            if let text = draft.notice?.text {
                notice(text: text, isProblem: draft.notice != .oneFile)
            } else if let failure = capture.state.failure {
                notice(text: "\(inboxText("inbox.capture.failed")). \(failure.kind.macMessage)", isProblem: true)
            }
        }
        .captureFilePickers($picking) { draft.read($0, to: capture) }
        .background { CapturePasteReader(isEnabled: isWriting) { read($0) } }
        .task { capture.send(.loadTypes) }
        .onChange(of: draft.focusRequests) { isWriting = true }
        .onChange(of: draft.sendRequests) { send() }
        .onChange(of: isWriting || holdsCaret && isLocked) { _, isWriting in onWriting(isWriting) }
        .onChange(of: isLocked) { _, isLocked in
            guard !isLocked, holdsCaret else { return }
            holdsCaret = false
            // The person may write somewhere else by now.
            if !(NSApp.keyWindow?.firstResponder is any NSTextInputClient) { isWriting = true }
        }
        .onDisappear { onWriting(false) }
    }
}

// MARK: - Subviews
private extension InboxCaptureField {

    var field: some View {
        VStack(alignment: .leading, spacing: MacMetrics.Spacing.small) {
            text
            if let attachment = capture.state.attachment {
                chip(attachment.filename, mimeType: attachment.mimeType, byteSize: attachment.byteSize) {
                    capture.send(.removeAttachment)
                    draft.submittedFile = nil
                    draft.attachWaiting(to: capture)
                }
                .disabled(capture.state.sending)
            }
            if let file = draft.waitingFile {
                chip(file.filename, mimeType: file.mimeType, byteSize: file.byteSize) { draft.waitingFile = nil }
            }
            HStack(spacing: 2) {
                typeMenu
                attachMenu
                Spacer(minLength: MacMetrics.Spacing.small)
                sendButton
            }
        }
        .padding(.top, style == .panel ? 16 : 9)
        .padding(.horizontal, style == .panel ? 16 : 10)
        .padding(.bottom, style == .panel ? 10 : 5)
        .modifier(InboxCaptureSurface(style: style))
        .overlay {
            if isTargeted {
                InboxDropMark(radius: style == .panel ? MacMetrics.Radius.large : MacMetrics.Radius.medium)
            }
        }
        .contentShape(.rect)
        .onTapGesture { isWriting = true }
        .overlay { CaptureDropCatcher(isTargeted: $isFieldDropTarget) { read($0) } }
        .animation(MacMetrics.animation, value: isTargeted)
    }

    @ViewBuilder var text: some View {
        let written = Binding(get: { draft.text }, set: { if !isLocked { draft.text = $0 } })
        let field = TextField(text: written, axis: .vertical) {
            Text("inbox.capture.placeholder", bundle: .module)
        }
        .textFieldStyle(.plain)
        .font(.system(size: style == .panel ? 16 : 13.5))
        .lineLimit(style == .panel ? 3...12 : 1...8)
        .focused($isWriting)
        .disabled(isLocked)
        .onKeyPress(.return, phases: .down) { press in
            guard press.modifiers.contains(.shift) else { return .ignored }
            NSApp.sendAction(#selector(NSTextView.insertNewlineIgnoringFieldEditor(_:)), to: nil, from: nil)
            return .handled
        }
        .onKeyPress(.escape) {
            guard style == .box else { return .ignored }
            isWriting = false
            return .handled
        }
        .onSubmit(send)
        .accessibilityIdentifier(MacInboxIdentifiers.captureText)
        if style == .panel { field.macInitialFocus($isWriting) } else { field }
    }

    var typeMenu: some View {
        Menu {
            Picker(selection: Binding(
                get: { capture.state.typeId },
                set: { capture.send(.pickType($0)) }
            )) {
                Text("inbox.capture.noType", bundle: .module).tag(String?.none)
                ForEach(capture.state.types) { type in
                    Text(verbatim: "\(type.emoji) \(type.label)").tag(String?.some(type.id))
                }
            } label: {
                Text("inbox.capture.type", bundle: .module)
            }
            .pickerStyle(.inline)
        } label: {
            if let type = pickedType {
                Text(verbatim: "\(type.emoji) \(type.label)")
            } else {
                Text("inbox.capture.type", bundle: .module)
            }
        }
        .menuStyle(.button)
        .macButton(.quiet)
        .menuIndicator(.hidden)
        .fixedSize()
        .padding(.horizontal, -8)
        .disabled(capture.state.sending)
        .help(Text("inbox.capture.type.help", bundle: .module))
        .accessibilityIdentifier(MacInboxIdentifiers.captureType)
    }

    var attachMenu: some View {
        Menu { CapturePickerButtons(picking: $picking) } label: { Image(systemName: "paperclip") }
            .menuStyle(.button)
            .macButton(.rowIcon)
            .menuIndicator(.hidden)
            .fixedSize()
            .disabled(capture.state.sending)
            .macHelp(Text("inbox.capture.attach", bundle: .module))
            .accessibilityIdentifier(MacInboxIdentifiers.captureAttach)
    }

    @ViewBuilder var sendButton: some View {
        if isLocked || draft.isReading {
            ProgressView().controlSize(.small).frame(width: 24, height: 24)
        } else {
            Button(action: send) {
                Image(systemName: "arrow.up").fontWeight(.semibold)
            }
            .buttonBorderShape(.circle)
            .controlSize(.regular)
            .macButton(.primary)
            .disabled(!canSend)
            .macHelp(Text("inbox.capture.send", bundle: .module))
            .accessibilityIdentifier(MacInboxIdentifiers.captureSend)
        }
    }

    func chip(
        _ filename: String,
        mimeType: String,
        byteSize: Int,
        remove: @escaping () -> Void
    ) -> some View {
        HStack(spacing: 6) {
            Image(systemName: mimeType.hasPrefix("image/") ? "photo" : "doc").foregroundStyle(.secondary)
            Text(verbatim: filename).lineLimit(1).truncationMode(.middle).help(filename)
            Text(Int64(byteSize), format: .byteCount(style: .file)).foregroundStyle(.secondary).fixedSize()
            Button(action: remove) { Image(systemName: "xmark.circle.fill") }
                .buttonStyle(.plain)
                .foregroundStyle(.secondary)
                .macHelp(Text("inbox.capture.remove", bundle: .module))
                .accessibilityIdentifier(MacInboxIdentifiers.captureRemove)
        }
        .macChip()
    }

    func notice(text: String, isProblem: Bool) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 5) {
            Image(systemName: isProblem ? "exclamationmark.triangle" : "info.circle").accessibilityHidden(true)
            Text(verbatim: text).fixedSize(horizontal: false, vertical: true)
        }
        .font(MacTypography.caption)
        .foregroundStyle(isProblem ? Theme.Colors.destructive : Color.secondary)
        .padding(.horizontal, style == .panel ? 16 : 2)
        .padding(.bottom, style == .panel ? 12 : 0)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier(MacInboxIdentifiers.captureNotice)
    }

    // MARK: Reading
    var isTargeted: Bool { isDropTarget || isFieldDropTarget }

    var pickedType: InboxCaptureType? {
        capture.state.types.first { $0.id == capture.state.typeId }
    }

    /// Asks the model, as its `state` follows a turn later.
    var isLocked: Bool { draft.isLocked(by: capture.currentState) }

    var canSend: Bool { !draft.isReading && !draft.isEmpty(with: capture.currentState.attachment) }
}

// MARK: - Actions
private extension InboxCaptureField {

    func send() {
        // The field gives the keyboard up when Return submits it.
        isWriting = true
        draft.attachWaiting(to: capture)
        guard canSend, !isLocked else { return }
        holdsCaret = true
        draft.submit(with: capture.currentState.attachment)
        // The shared layer is sending by the time this returns, and the failure of the capture before is gone, so
        // nothing can be typed in between.
        capture.send(
            .submit(text: draft.text, day: IsoDay.string(from: .now), time: ClockTime.string(from: .now)),
            keepingWhile: \.sending
        )
        if draft.waitingFile != nil { draft.attachWaitingOnceSent(to: capture) }
    }

    func read(_ paste: CapturePaste) { draft.read(CaptureFileReading(paste), to: capture) }
}

// MARK: - Surface
/// The field over the list is a card on the bar; the panel of a new capture is one already.
private struct InboxCaptureSurface: ViewModifier {

    let style: InboxCaptureField.Style

    func body(content: Content) -> some View {
        switch style {
        case .box: content.macCard()
        case .panel: content
        }
    }
}

/// Where the files that are dragged would land.
private struct InboxDropMark: View {

    let radius: CGFloat

    var body: some View {
        RoundedRectangle(cornerRadius: radius)
            .fill(Theme.Colors.appAccent.opacity(0.08))
            .strokeBorder(Theme.Colors.appAccent, lineWidth: 2)
            .allowsHitTesting(false)
    }
}

// MARK: - Notice
private extension InboxCaptureDraft.Notice {

    /// What the field says under it; a capture that went through is told by the list, whose rows would jump.
    var text: String? {
        switch self {
        case .captured: nil
        case .oneFile: inboxText("inbox.capture.oneFile")
        case .problem(let problem): problem.message
        }
    }
}

// MARK: - Message
extension CaptureFileProblem {

    var message: String {
        switch self {
        case .unreadable: FailureKind?.some(.invalidData).macMessage
        case .unsupported: inboxText("inbox.capture.unsupported")
        }
    }
}

// MARK: - Sending
extension InboxCaptureDraft {

    /// Attaches `file` to what is being written, in place of a file that is there. It waits for the end of a capture on
    /// its way, which clears the attachment, and behind the file of a refused one, which is sent again.
    func attach(_ file: CaptureFile, to capture: InboxCaptureStore) {
        let state = capture.currentState
        let isRefused = submittedFile != nil && state.attachment == submittedFile
        guard state.sending || isRefused else { return capture.attach(file) }
        let isWaiting = waitingFile != nil
        waitingFile = file
        if state.sending, !isWaiting { attachWaitingOnceSent(to: capture) }
    }

    /// Attaches the file that waits, unless a capture on its way or one that was refused has its own.
    func attachWaiting(to capture: InboxCaptureStore) {
        guard let file = waitingFile, !capture.currentState.sending, capture.currentState.attachment == nil else {
            return
        }
        waitingFile = nil
        capture.attach(file)
    }

    func attachWaitingOnceSent(to capture: InboxCaptureStore) {
        Task {
            await capture.wait(while: \.sending)
            attachWaiting(to: capture)
        }
    }
}

// MARK: - Store
extension InboxCaptureStore {

    func attach(_ file: CaptureFile) {
        send(.attach(filename: file.filename, mimeType: file.mimeType, base64: file.base64, source: file.source))
    }

    /// Returns once `isBusy` ended or the task was cancelled. It asks the model, because nobody updates `state` once
    /// the page is gone.
    func wait(while isBusy: (InboxCaptureState) -> Bool) async {
        while isBusy(currentState), !Task.isCancelled { try? await Task.sleep(for: .milliseconds(50)) }
    }
}
