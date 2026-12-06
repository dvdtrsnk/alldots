import CoreKit
import DesignSystem
import SwiftUI

/// The row under today's Inbox items that writes something down into the Inbox: a type picked from a menu, a text,
/// and a photo, a file or, on an iPhone or iPad with the document scanner, a scanned document. The text stays in this
/// view until it is sent; a capture that went through clears it.
struct JournalCaptureRow: View {

    // MARK: - Dependencies
    @ObservedObject var viewModel: JournalCaptureViewModel
    /// The day the capture is written on, `YYYY-MM-DD`.
    let day: String

    // MARK: - State
    @State private var draft = ""
    @State private var picking: CaptureFilePicking?
    /// A picked photo or file whose bytes could not be read, or a scan that could not be kept.
    @State private var unreadable = false

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.small) {
            if let attachment = viewModel.state.attachment {
                attachmentChip(attachment)
            }
            HStack(spacing: Theme.Spacing.small) {
                typeMenu
                TextField(text: $draft) { Text("journal.capture.placeholder", bundle: .module) }
                    .submitLabel(.send)
                    .onSubmit(send)
                    .disabled(viewModel.state.sending)
                    .accessibilityIdentifier(JournalIdentifiers.captureText)
                attachMenu
                if viewModel.state.sending {
                    ProgressView()
                } else if canSend {
                    Button(action: send) {
                        Label { Text("journal.capture.send", bundle: .module) } icon: {
                            Image(systemName: "arrow.up.circle.fill")
                        }
                    }
                    .labelStyle(.iconOnly)
                    .font(.title2)
                    .accessibilityIdentifier(JournalIdentifiers.captureSend)
                }
            }
        }
        .captureFilePickers(
            $picking,
            onFile: { file, source in viewModel.attach(file, source: source) },
            onScan: { pages in viewModel.attachScan(pages, scannedAt: .now) },
            onUnreadable: { unreadable = true }
        )
        .onChange(of: viewModel.captured) { _, _ in draft = "" }
        .alert(Text("journal.capture.failed", bundle: .module), isPresented: $unreadable) {
            Button(role: .cancel) {} label: { Text("journal.problem.dismiss", bundle: .module) }
        } message: {
            Text(FailureKind.message(for: .invalidData))
        }
        .task { viewModel.loadTypes() }
    }
}

// MARK: - Subviews
private extension JournalCaptureRow {

    var typeMenu: some View {
        Menu {
            Picker(selection: Binding(get: { viewModel.state.typeId }, set: { viewModel.pickType($0) })) {
                Text("journal.capture.noType", bundle: .module).tag(String?.none)
                ForEach(viewModel.state.types) { type in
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
        .accessibilityLabel(Text("journal.capture.type", bundle: .module))
        .accessibilityValue(Text(verbatim: pickedType?.label ?? ""))
        .accessibilityIdentifier(JournalIdentifiers.captureType)
    }

    var attachMenu: some View {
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
                .accessibilityIdentifier(JournalIdentifiers.captureScan)
            }
        } label: {
            Label { Text("journal.capture.attach", bundle: .module) } icon: { Image(systemName: "paperclip") }
        }
        .labelStyle(.iconOnly)
        .disabled(viewModel.state.sending)
        .accessibilityIdentifier(JournalIdentifiers.captureAttach)
    }

    func attachmentChip(_ attachment: InboxCaptureAttachment) -> some View {
        HStack(spacing: Theme.Spacing.small) {
            Label {
                VStack(alignment: .leading, spacing: 0) {
                    Text(verbatim: attachment.filename).lineLimit(1)
                    Text(Int64(attachment.byteSize), format: .byteCount(style: .file))
                        .font(.footnote)
                        .foregroundStyle(Theme.Colors.secondaryText)
                }
            } icon: {
                Image(systemName: attachment.mimeType.hasPrefix("image/") ? "photo" : "doc")
            }
            Spacer(minLength: 0)
            Button(action: viewModel.removeAttachment) {
                Label { Text("journal.capture.remove", bundle: .module) } icon: {
                    Image(systemName: "xmark.circle.fill")
                }
            }
            .labelStyle(.iconOnly)
            .foregroundStyle(Theme.Colors.secondaryText)
            .accessibilityIdentifier(JournalIdentifiers.captureRemove)
        }
    }

    var pickedType: InboxCaptureType? {
        viewModel.state.types.first { $0.id == viewModel.state.typeId }
    }

    var canSend: Bool {
        !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || viewModel.state.attachment != nil
    }
}

// MARK: - Actions
private extension JournalCaptureRow {

    func send() {
        guard canSend, !viewModel.state.sending else { return }
        viewModel.submit(text: draft, day: day, time: ClockTime.string(from: .now))
    }
}
