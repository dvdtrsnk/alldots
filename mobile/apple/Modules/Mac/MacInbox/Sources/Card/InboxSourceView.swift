import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// What the card was made from, on a tinted panel: the captured text with its files, the transcript with what a
/// speaker said, or the run that asked.
struct InboxSourceView: View {

    // MARK: - Dependencies
    let card: InboxCard
    @ObservedObject var desk: InboxDesk
    @State private var isHovering = false
    @Environment(\.macTextScale)
    private var scale

    // MARK: - Body
    var body: some View {
        if card.origin != nil || !card.quotes.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                if let origin = card.origin { lines(of: origin) }
                ForEach(card.quotes, id: \.self) { quote in
                    Text(verbatim: quote).font(MacTypography.reading(scale: scale))
                }
                if let meta {
                    Text(verbatim: meta).font(MacTypography.caption).foregroundStyle(.secondary)
                }
            }
            .textSelection(.enabled)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 14)
            .padding(.vertical, 12)
            .background(Color.primary.opacity(MacMetrics.Fill.hover), in: .rect(cornerRadius: MacMetrics.Radius.medium))
            .overlay(alignment: .topTrailing) {
                if desk.isSourceChangeable(card) {
                    Button { desk.edit(.card(card.id)) } label: { Image(systemName: "pencil") }
                        .macButton(.icon)
                        .macHelp(Text("inbox.item.edit", bundle: .module))
                        .opacity(isHovering ? 1 : 0)
                        .padding(6)
                        .accessibilityIdentifier(MacInboxIdentifiers.editSource)
                }
            }
            .macHover($isHovering)
        }
    }
}

// MARK: - Private
private extension InboxSourceView {

    @ViewBuilder
    func lines(of origin: InboxOrigin) -> some View {
        switch origin.kind {
        case .capture:
            if let text = origin.text, !text.isEmpty {
                Text(Self.linked(text))
                    .font(MacTypography.reading(scale: scale))
                    .lineSpacing(2)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.trailing, desk.isSourceChangeable(card) ? 20 : 0)
            }
            if !origin.attachments.isEmpty {
                InboxAttachmentTiles(
                    attachments: origin.attachments,
                    owner: .card(card.id),
                    files: desk.attachments
                )
            }
        case .transcript:
            Label {
                Text(verbatim: origin.name ?? inboxText("inbox.transcript")).font(MacTypography.bodyStrong)
            } icon: {
                Image(systemName: "waveform").foregroundStyle(.secondary)
            }
        case .run:
            if let title = origin.runTitle { Text(verbatim: title).font(.system(size: 15, weight: .semibold)) }
        }
    }

    var meta: String? {
        guard let origin = card.origin else { return nil }
        switch origin.kind {
        case .capture:
            let when = InboxFormatting.captured(date: origin.date, time: origin.time)
            let type = [origin.typeEmoji, origin.typeLabel].compactMap { $0 }.joined(separator: " ")
            let parts = [when.map { inboxText("inbox.captured", $0) }, type].compactMap { $0 }.filter { !$0.isEmpty }
            return parts.isEmpty ? nil : parts.joined(separator: " · ")
        case .transcript: return InboxFormatting.day(origin.date)
        case .run: return origin.runSource
        }
    }
}

// MARK: - Links
extension InboxSourceView {

    /// `text` with the addresses the app opens as links.
    static func linked(_ text: String) -> AttributedString {
        var linked = AttributedString(text)
        let detector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue)
        for match in detector?.matches(in: text, range: NSRange(text.startIndex..., in: text)) ?? [] {
            guard let url = match.url, url.isOpenable, let range = Range(match.range, in: text),
                  let place = Range(range, in: linked) else { continue }
            linked[place].link = url
            linked[place].foregroundColor = Theme.Colors.appAccent
        }
        return linked
    }
}
