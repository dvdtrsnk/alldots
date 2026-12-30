import CoreKit
import MacKit
import SwiftUI

/// The text of one message: a reply as Markdown, a message of the person as they wrote it. A link to an item opens it
/// in the app, any other one in the browser.
struct SempMessageText: View {

    // MARK: - Dependencies
    let text: String
    let isMarkdown: Bool
    var actions: [SempTextAction] = []
    /// The mentions of a message of the person.
    var mentions: [SempEntryMention] = []
    /// What the conversation knows of the items it links to: the database of each.
    var databaseKeys: [String: String] = [:]
    /// The tenant of each item of a shared project it knows.
    var spaceIds: [String: String] = [:]
    /// For a text an agent wrote in a space, whose members it works for: a link opens a web page and nothing else.
    var opensOnlyWeb = false
    @Environment(\.macNavigator)
    private var navigator
    @Environment(\.macTextScale)
    private var scale
    @Environment(\.openURL)
    private var openURL

    // MARK: - Body
    var body: some View {
        SempTextView(
            text: rendered, fillsWidth: isMarkdown, openLink: open, actions: actions,
            shared: isMarkdown ? text : nil
        )
    }

    // MARK: - Private
    private var rendered: NSAttributedString {
        let size = SempStyle.textSize * scale
        return isMarkdown
            ? SempRenderedText.markdown(text, size: size)
            : SempRenderedText.plain(text, size: size, mentions: mentions)
    }

    /// The page a link to an item opens, in the tenant of the card that knows it.
    func destination(of link: SempLink) -> MacDestination {
        .item(id: link.itemId, databaseKey: databaseKeys[link.itemId], spaceId: spaceIds[link.itemId])
    }

    private func open(_ url: URL) {
        if opensOnlyWeb {
            if url.scheme?.lowercased() == "https" { openURL(url) }
        } else if let link = SempLink(url) {
            navigator.follow(destination(of: link))
        } else if url.isOpenable || url.scheme?.lowercased() == "tel" {
            // An answer can quote a mail or a page of anybody, so no other scheme opens an app or a file.
            openURL(url)
        }
    }
}

/// The texts written lately: a conversation draws again with every state, its messages hardly ever change.
@MainActor
private enum SempRenderedText {

    private static let cache: NSCache<NSString, NSAttributedString> = {
        let cache = NSCache<NSString, NSAttributedString>()
        cache.countLimit = 400
        return cache
    }()

    static func markdown(_ text: String, size: CGFloat) -> NSAttributedString {
        cached("m\(size) \(text)") { SempMarkdownText(size: size).render(text) }
    }

    static func plain(_ text: String, size: CGFloat, mentions: [SempEntryMention]) -> NSAttributedString {
        let spans = mentions.map { "\($0.start):\($0.length):\($0.itemId)" }.joined(separator: " ")
        return cached("p\(size) \(spans) \(text)") {
            SempMarkdownText.plain(text, size: size, mentions: mentions)
        }
    }

    private static func cached(_ key: String, _ make: () -> NSAttributedString) -> NSAttributedString {
        if let text = cache.object(forKey: key as NSString) { return text }
        let text = make()
        cache.setObject(text, forKey: key as NSString)
        return text
    }
}
