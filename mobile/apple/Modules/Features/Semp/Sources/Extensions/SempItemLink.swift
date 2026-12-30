import CoreKit
import DesignSystem
import SwiftUI

/// The address `alldots://items/<id>` that a mention and a reply use for an item.
enum SempItemLink {

    static func url(itemId: String) -> URL? {
        URL(string: "alldots://items/\(itemId)")
    }

    static func itemId(of url: URL) -> String? {
        guard url.scheme?.lowercased() == "alldots", url.host() == "items" else { return nil }
        let id = url.lastPathComponent
        return id.isEmpty || id == "/" ? nil : id
    }

    /// A sent message with its mentions highlighted and tappable.
    static func text(_ text: String, mentions: [SempEntryMention]) -> AttributedString {
        var result = AttributedString(text)
        for mention in mentions {
            let start = SempDraftText.index(at: mention.start, in: result)
            let end = SempDraftText.index(at: mention.start + mention.length, in: result)
            result[start..<end].link = url(itemId: mention.itemId)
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
