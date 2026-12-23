import AppKit
import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// Writes something down into the Inbox: a text, its type and a picture or a file, picked, dropped or pasted. Return
/// sends it and ⇧Return starts a new line; a capture that went through clears the field and leaves the caret there for
/// the next one.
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
    /// Tells whether the caret is in the field.
    var onWriting: (Bool) -> Void = { _ in }

    // MARK: - State
    @State private var picking: CaptureFilePicking?
    @State private var isFieldDropTarget = false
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
        .captureFilePickers($picking) { take($0) }
        .background { CapturePasteReader(isEnabled: isWriting) { attach($0) } }
        .task { capture.send(.loadTypes) }
        .onChange(of: draft.focusRequests) { isWriting = true }
        .onChange(of: draft.sendRequests) { send() }
        .onChange(of: isWriting) { _, isWriting in onWriting(isWriting) }
    }
}

// MARK: - Subviews
private extension InboxCaptureField {

    var field: some View {
        VStack(alignment: .leading, spacing: MacMetrics.Spacing.small) {
            text
            if let attachment = capture.state.attachment { chip(attachment) }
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
        .background(style == .panel ? .clear : MacColors.floating, in: .rect(cornerRadius: MacMetrics.Radius.medium))
        .overlay {
            RoundedRectangle(cornerRadius: style == .panel ? MacMetrics.Radius.large : MacMetrics.Radius.medium)
                .strokeBorder(border, lineWidth: isTargeted ? 2 : 1)
                .allowsHitTesting(false)
        }
        .contentShape(.rect)
        .onTapGesture { isWriting = true }
        .overlay { CaptureDropCatcher(isTargeted: $isFieldDropTarget) { attach($0) } }
        .animation(MacMetrics.animation, value: isWriting)
        .animation(MacMetrics.animation, value: isTargeted)
    }

    @ViewBuilder var text: some View {
        let field = TextField(text: $draft.text, axis: .vertical) {
            Text("inbox.capture.placeholder", bundle: .module)
        }
        .textFieldStyle(.plain)
        .font(.system(size: style == .panel ? 16 : 13.5))
        .lineLimit(style == .panel ? 3...12 : 1...8)
        .focused($isWriting)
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
        .buttonStyle(.macQuiet)
        .fixedSize()
        .disabled(capture.state.sending)
        .help(Text("inbox.capture.type.help", bundle: .module))
        .accessibilityIdentifier(MacInboxIdentifiers.captureType)
    }

    var attachMenu: some View {
        Menu { CapturePickerButtons(picking: $picking) } label: { Image(systemName: "paperclip") }
            .menuStyle(.button)
            .buttonStyle(.macIcon)
            .menuIndicator(.hidden)
            .fixedSize()
            .disabled(capture.state.sending)
            .macHelp(Text("inbox.capture.attach", bundle: .module))
            .accessibilityIdentifier(MacInboxIdentifiers.captureAttach)
    }

    @ViewBuilder var sendButton: some View {
        if capture.state.sending {
            ProgressView().controlSize(.small).frame(width: 24, height: 24)
        } else {
            Button(action: send) {
                Image(systemName: "arrow.up.circle.fill")
                    .font(.system(size: 18))
                    .foregroundStyle(canSend ? AnyShapeStyle(Theme.Colors.appAccent) : AnyShapeStyle(.quaternary))
                    .frame(width: 24, height: 24)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .disabled(!canSend)
            .macHelp(Text("inbox.capture.send", bundle: .module))
            .accessibilityIdentifier(MacInboxIdentifiers.captureSend)
        }
    }

    func chip(_ attachment: InboxCaptureAttachment) -> some View {
        HStack(spacing: 6) {
            Image(systemName: attachment.mimeType.hasPrefix("image/") ? "photo" : "doc").foregroundStyle(.secondary)
            Text(verbatim: attachment.filename).lineLimit(1).truncationMode(.middle).help(attachment.filename)
            Text(Int64(attachment.byteSize), format: .byteCount(style: .file)).foregroundStyle(.secondary).fixedSize()
            Button { capture.send(.removeAttachment) } label: { Image(systemName: "xmark.circle.fill") }
                .buttonStyle(.plain)
                .foregroundStyle(.secondary)
                .disabled(capture.state.sending)
                .macHelp(Text("inbox.capture.remove", bundle: .module))
                .accessibilityIdentifier(MacInboxIdentifiers.captureRemove)
        }
        .font(MacTypography.caption)
        .padding(.horizontal, 8)
        .frame(height: 24)
        .background(Color.primary.opacity(0.06), in: .rect(cornerRadius: MacMetrics.Radius.small))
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

    var border: Color {
        if isTargeted { return Theme.Colors.appAccent }
        if style == .panel { return .clear }
        return Color.primary.opacity(isWriting ? 0.22 : 0.11)
    }

    var pickedType: InboxCaptureType? {
        capture.state.types.first { $0.id == capture.state.typeId }
    }

    var canSend: Bool { !draft.isEmpty(with: capture.state.attachment) }
}

// MARK: - Actions
private extension InboxCaptureField {

    func send() {
        // The field gives the keyboard up when Return submits it.
        isWriting = true
        guard canSend, !capture.state.sending else { return }
        draft.submit()
        capture.send(
            .submit(text: draft.text, day: IsoDay.string(from: .now), time: ClockTime.string(from: .now)),
            keepingWhile: \.sending
        )
    }

    func take(_ result: Result<CaptureFile, CaptureFileProblem>) {
        switch result {
        case .success(let file):
            draft.notice = nil
            capture.attach(file)
        case .failure(let problem): draft.notice = .problem(problem)
        }
        isWriting = true
    }

    func attach(_ paste: CapturePaste) {
        Task {
            let (result, isOneOfMany) = await paste.read()
            take(result)
            if isOneOfMany, draft.notice == nil { draft.notice = .oneFile }
        }
    }
}

// MARK: - Reading
extension CapturePaste {

    /// The first file, and whether there were more.
    @MainActor
    func read() async -> (Result<CaptureFile, CaptureFileProblem>, isOneOfMany: Bool) {
        let result = await Result.reading { () throws(CaptureFileProblem) in
            switch self {
            case .picture(let data):
                try CaptureFile.picture(data, named: CaptureFile.pictureName, source: .files)
            case .files(let urls): try await CaptureFile.read(urls[0])
            }
        }
        if case .files(let urls) = self { return (result, urls.count > 1) }
        return (result, false)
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
extension InboxCaptureStore {

    /// Attaches `file` to the capture being written, once the one being sent, whose end clears the attachment, is gone.
    func attach(_ file: CaptureFile) {
        guard !currentState.sending else {
            Task {
                await wait(while: \.sending)
                attach(file)
            }
            return
        }
        send(.attach(filename: file.filename, mimeType: file.mimeType, base64: file.base64, source: file.source))
    }

    /// Attaches `file` to the item `itemId`, captured before.
    func attach(_ file: CaptureFile, to itemId: String) {
        change(itemId, with: .attachToItem(
            itemId: itemId,
            filename: file.filename,
            mimeType: file.mimeType,
            base64: file.base64,
            source: file.source
        ))
    }

    /// Sends `action`, which changes the item `itemId`, after the change of it that is on its way: an item takes one
    /// at a time.
    func change(_ itemId: String, with action: InboxCaptureAction) {
        guard currentState.changing.contains(itemId) else { return send(action) }
        Task {
            await wait { $0.changing.contains(itemId) }
            change(itemId, with: action)
        }
    }

    /// Returns once `isBusy` ended. It asks the model, because nobody updates `state` once the page is gone.
    func wait(while isBusy: (InboxCaptureState) -> Bool) async {
        while isBusy(currentState) { try? await Task.sleep(for: .milliseconds(50)) }
    }
}
