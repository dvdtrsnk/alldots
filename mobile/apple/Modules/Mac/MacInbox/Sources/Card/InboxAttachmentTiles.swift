import CoreKit
import DesignSystem
import MacKit
import QuickLookThumbnailing
import SwiftUI

/// The files of a capture: a picture or a document as a picture of itself, any other file by its name. A click opens it
/// in Quick Look, where the arrows go through the files of the same capture.
struct InboxAttachmentTiles: View {

    // MARK: - Dependencies
    let attachments: [InboxAttachment]
    let owner: InboxAttachments.Owner
    @ObservedObject var files: InboxAttachments
    /// Takes a file away from the item; nil where the files only show.
    var remove: ((InboxAttachment) -> Void)?

    // MARK: - Body
    var body: some View {
        InboxFlow(spacing: 8) {
            ForEach(attachments) { attachment in
                Group {
                    if attachment.hasThumbnail {
                        Button { files.show(attachment.id, of: owner) } label: {
                            InboxThumbnail(attachment: attachment, file: files.files[attachment.id])
                        }
                        .buttonStyle(.plain)
                    } else {
                        Button { files.show(attachment.id, of: owner) } label: { name(attachment) }
                            .macButton(.second())
                    }
                }
                .overlay(alignment: .center) {
                    if files.openingId == attachment.id { ProgressView().controlSize(.small) }
                }
                .contextMenu { menu(attachment) }
                .help(attachment.title)
                .accessibilityLabel(Text(verbatim: attachment.title))
                .accessibilityIdentifier(MacInboxIdentifiers.attachmentPrefix + attachment.id)
            }
        }
    }

    // MARK: - Private
    private func name(_ attachment: InboxAttachment) -> some View {
        HStack(spacing: 6) {
            Image(systemName: attachment.symbol).foregroundStyle(.secondary)
            Text(verbatim: attachment.title).lineLimit(1).truncationMode(.middle)
        }
        .frame(maxWidth: 240)
        .fixedSize(horizontal: true, vertical: false)
    }

    @ViewBuilder
    private func menu(_ attachment: InboxAttachment) -> some View {
        Button { files.show(attachment.id, of: owner) } label: {
            Label(inboxText("inbox.attachment.open"), systemImage: "eye")
        }
        if let remove {
            Button(role: .destructive) { remove(attachment) } label: {
                Label(inboxText("inbox.item.removeAttachment"), systemImage: "minus.circle")
            }
        }
    }
}

/// A picture of the file at `file`, in a frame of its proportions that waits for it.
private struct InboxThumbnail: View {

    // MARK: - Dependencies
    let attachment: InboxAttachment
    let file: URL?
    @State private var image: NSImage?
    @Environment(\.displayScale)
    private var scale

    private static let height: CGFloat = 128
    private static let widest: CGFloat = 240

    // MARK: - Body
    var body: some View {
        ZStack {
            if let image {
                Image(nsImage: image).resizable().scaledToFit()
            } else {
                VStack(spacing: 6) {
                    Image(systemName: attachment.symbol).font(.system(size: 20, weight: .light))
                    Text(verbatim: attachment.title).font(MacTypography.caption).lineLimit(2)
                }
                .foregroundStyle(.secondary)
                .padding(8)
                .frame(width: Self.height)
                .frame(maxHeight: .infinity)
                .background(Color.primary.opacity(MacMetrics.Fill.hover))
            }
        }
        .frame(height: Self.height)
        .frame(maxWidth: Self.widest)
        .fixedSize(horizontal: true, vertical: false)
        .clipShape(.rect(cornerRadius: MacMetrics.Radius.small))
        .macCard(radius: MacMetrics.Radius.small)
        .task(id: file) {
            guard let file else { return }
            let request = QLThumbnailGenerator.Request(
                fileAt: file,
                size: CGSize(width: Self.widest, height: Self.height),
                scale: scale,
                representationTypes: .thumbnail
            )
            image = try? await QLThumbnailGenerator.shared.generateBestRepresentation(for: request).nsImage
        }
    }
}
