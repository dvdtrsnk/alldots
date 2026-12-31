import CoreKit
import DesignSystem
import SwiftUI

/// The links of a chat to the items it mentions.
enum SempItemLink {

    /// What a tap on a link of a chat does.
    enum Tap: Equatable {

        case item(String)
        case system
        /// An answer can quote a mail or a page of anybody, so no other scheme opens an app or a file.
        case nothing
    }

    static func tap(on url: URL) -> Tap {
        if let itemId = ItemLink.itemId(of: url) { return .item(itemId) }
        return url.isOpenableInAnswer ? .system : .nothing
    }

    /// A sent message with its mentions highlighted and tappable.
    static func text(_ text: String, mentions: [SempEntryMention]) -> AttributedString {
        var result = AttributedString(text)
        for mention in mentions {
            let start = SempDraftText.index(at: mention.start, in: result)
            let end = SempDraftText.index(at: mention.start + mention.length, in: result)
            result[start..<end].link = ItemLink.url(itemId: mention.itemId)
            result[start..<end].foregroundColor = Theme.Colors.accent
            result[start..<end].backgroundColor = Theme.Colors.accent.opacity(0.12)
            result[start..<end].inlinePresentationIntent = .stronglyEmphasized
        }
        return result
    }
}

// MARK: - Item keys
extension SempThreadState {

    /// The database of an item the conversation shows, which a link to it does not carry.
    func databaseKey(of itemId: String) -> String? {
        for entry in entries {
            if let key = entry.changes.first(where: { $0.itemId == itemId })?.databaseKey { return key }
            if let key = entry.mentions.first(where: { $0.itemId == itemId })?.databaseKey { return key }
            if let key = entry.chips.first(where: { $0.itemId == itemId })?.databaseKey { return key }
        }
        return nil
    }
}
