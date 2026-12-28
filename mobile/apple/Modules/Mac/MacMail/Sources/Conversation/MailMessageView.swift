import AppKit
import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// One message of a conversation. Closed it shows the sender, the time and the first line; open it shows the
/// recipients, the whole body and the files that came with it. A message whose body is only at the mail provider shows
/// its preview while the body is fetched, and why it could not be fetched with a way to try again.
struct MailMessageView: View {

    // MARK: - Dependencies
    let message: MailMessageItem
    /// The shared projects a file can be copied into.
    var projects: [MailSpaceProjectView] = []
    /// Set for a message of a project's mail, whose files open in Quick Look without a Files item.
    var preview: ((String) -> Void)?
    let send: (MailThreadAction) -> Void
    @Environment(\.mailComposer)
    private var composer
    @Environment(\.macTextScale)
    private var scale
    @Environment(\.openURL)
    private var openURL

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button { send(.toggleMessage(emailId: message.id)) } label: { header }
                .buttonStyle(.plain)
                .contextMenu { menu }
                .accessibilityAddTraits(message.expanded ? .isSelected : [])
                .accessibilityIdentifier(MacMailIdentifiers.messageHeaderPrefix + message.id)
            if message.expanded {
                VStack(alignment: .leading, spacing: 10) {
                    images
                    content
                    if !message.attachments.isEmpty { attachments }
                }
                .padding(.leading, 44)
                .padding(.trailing, 6)
                .padding(.bottom, 14)
            }
        }
    }
}

// MARK: - Subviews
private extension MailMessageView {

    var header: some View {
        HStack(alignment: .top, spacing: 8) {
            MailAvatar(name: message.fromName, address: message.fromAddress)
            VStack(alignment: .leading, spacing: 1) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(verbatim: message.fromName).font(MacTypography.body.weight(.semibold)).lineLimit(1)
                    if message.expanded && message.fromAddress != message.fromName {
                        Text(verbatim: message.fromAddress)
                            .font(MacTypography.caption)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                            .truncationMode(.middle)
                    }
                    Spacer(minLength: 0)
                    if !message.expanded && !message.attachments.isEmpty {
                        Image(systemName: "paperclip").font(.system(size: 10.5)).foregroundStyle(.secondary)
                    }
                    Text(verbatim: MailFormatting.messageTime(message.date))
                        .font(MacTypography.caption.monospacedDigit())
                        .foregroundStyle(.secondary)
                        .fixedSize()
                        .help(MailFormatting.fullTime(message.date))
                }
                Text(verbatim: message.expanded ? recipients : firstLine)
                    .font(message.expanded ? MacTypography.caption : MacTypography.body)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .help(message.expanded ? recipients : "")
            }
        }
        .padding(.horizontal, 6)
        .padding(.vertical, 9)
        .macRow()
    }

    @ViewBuilder var menu: some View {
        Button { composer(.new, MailLetter(recipients: [message.fromAddress])) } label: {
            Text(verbatim: mailText("mail.compose.toPerson", message.fromName))
        }
        Button {
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(message.fromAddress, forType: .string)
        } label: { Text("mail.message.copyAddress", bundle: .module) }
    }

    /// What the message left out for the person's privacy, with the way to see it.
    @ViewBuilder var images: some View {
        switch message.remoteImages {
        case .none, .shown: EmptyView()
        case .blocked, .loading, .failed:
            MailNotice(
                symbol: "photo.badge.exclamationmark",
                tint: .secondary,
                text: mailText(message.remoteImages == .failed ? "mail.images.failed" : "mail.images.blocked"),
                action: message.remoteImages == .loading
                    ? Text("mail.images.loading", bundle: .module) : Text("mail.images.show", bundle: .module),
                actionIdentifier: MacMailIdentifiers.messageImagesPrefix + message.id,
                perform: { send(.loadBody(emailId: message.id, remoteImages: true)) }
            )
            .help(mailText("mail.images.reason"))
            .disabled(message.remoteImages == .loading)
        }
    }

    @ViewBuilder var content: some View {
        if let missing = message.missing {
            snippet
            Text(verbatim: missing.text)
                .font(MacTypography.caption)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier(MacMailIdentifiers.messageMissingPrefix + message.id)
        } else {
            fetched
        }
    }

    @ViewBuilder var fetched: some View {
        switch message.bodyPhase {
        case .ready:
            MailBodyView(document: document, openLink: open)
        case .remote, .loading:
            snippet
            HStack(spacing: 6) {
                ProgressView().controlSize(.mini)
                Text("mail.message.loading", bundle: .module).font(MacTypography.caption).foregroundStyle(.secondary)
            }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier(MacMailIdentifiers.messageLoadingPrefix + message.id)
        case .failed:
            snippet
            MailNotice(
                symbol: "exclamationmark.triangle.fill",
                text: MailContentUnavailable.message(for: message.bodyFailure, unavailable: message.bodyUnavailable),
                action: Text("mail.message.retry", bundle: .module),
                actionIdentifier: MacMailIdentifiers.messageRetryPrefix + message.id,
                perform: { send(.loadBody(emailId: message.id)) }
            )
        }
    }

    var document: MailBodyDocument {
        MailBodyDocument(
            content: message.bodyHtml.map(MailBodyDocument.Content.html) ?? .text(message.bodyText),
            showsRemoteImages: message.remoteImages == .shown,
            scale: scale
        )
    }

    func open(_ url: URL) {
        if let letter = MailLink.letter(url) { composer(.new, letter) } else { openURL(url) }
    }

    @ViewBuilder var snippet: some View {
        if let text = message.preview, !text.isEmpty {
            Text(verbatim: text)
                .font(.system(size: 14 * scale))
                .foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    var attachments: some View {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 250), spacing: 8)], alignment: .leading, spacing: 8) {
            ForEach(message.attachments) { file in
                MailAttachmentTile(
                    file: file,
                    save: { send(.saveAttachment(emailId: message.id, attachmentId: file.id)) },
                    open: { send(.open(.file(fileItemId: $0))) },
                    projects: projects,
                    copy: { send(.copyAttachment(emailId: message.id, attachmentId: file.id, project: $0)) },
                    openCopy: { send(.open(.inSpace($0))) },
                    preview: preview.map { preview in { preview(file.id) } }
                )
            }
        }
        .padding(.top, 4)
    }

    var recipients: String {
        let copies = message.ccNames.joined(separator: ", ")
        return [
            mailText("mail.message.to", message.toNames.joined(separator: ", ")),
            copies.isEmpty ? nil : mailText("mail.message.cc", copies)
        ].compactMap(\.self).joined(separator: mailSeparator)
    }

    /// The beginning of the text once it is there, in one line, else the preview the server keeps.
    var firstLine: String {
        guard message.bodyPhase == .ready else { return message.preview ?? "" }
        return message.bodyText.prefix(400).split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }
}
