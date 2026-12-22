import Foundation

/// The HTML page that shows the body of one message. What the server sends is sanitized: it has no script, no style
/// sheet and no address of an image on another server unless the person asked for them. The page keeps to that by
/// itself as well: its policy allows nothing but inline styles and images, those of other servers only when asked for.
struct MailBodyDocument: Equatable {

    // MARK: - Content
    enum Content: Equatable {

        case html(String)
        case text(String)
    }

    // MARK: - Properties
    let content: Content
    var showsRemoteImages = false
    var scale: CGFloat = 1

    // MARK: - Page
    var page: String {
        let images = showsRemoteImages ? "data: https:" : "data:"
        let policy = "default-src 'none'; style-src 'unsafe-inline'; img-src \(images); upgrade-insecure-requests"
        return """
        <!doctype html><html><head><meta charset="utf-8">\
        <meta http-equiv="Content-Security-Policy" content="\(policy)">\
        <style>\(Self.style(scale: scale))</style></head><body><div id="message">\(bodyHTML)</div></body></html>
        """
    }

    private var bodyHTML: String {
        switch content {
        case .html(let html): Self.foldingQuotes(html)
        case .text(let text): Self.html(ofText: text)
        }
    }

    /// The page has the colours of `MacColors.page`, on which it lies.
    private static func style(scale: CGFloat) -> String {
        """
        :root{color-scheme:light dark;--link:light-dark(#164A78,#7FB2E5);--line:light-dark(#0000001f,#ffffff26);\
        --quiet:light-dark(#00000008,#ffffff0d);--muted:light-dark(#6b6b70,#a1a1a6)}
        html,body{margin:0;padding:0;background:light-dark(#FDFCFB,#151618);overflow:hidden}
        body{font:\(14 * scale)px/1.5 -apple-system,sans-serif;color:-apple-system-label;overflow-wrap:break-word;\
        -webkit-text-size-adjust:none}
        #message{display:flow-root;overflow-x:auto}
        #message>:first-child{margin-top:0}#message>:last-child{margin-bottom:0}
        p{margin:0 0 .8em}h1{font-size:1.5em}h2{font-size:1.25em}h3{font-size:1.1em}
        h1,h2,h3,h4,h5,h6{line-height:1.25;margin:1em 0 .5em}
        a{color:var(--link)}img{max-width:100%;height:auto}img:not([src]),img[src^="cid:"]{display:none}
        hr{border:0;border-top:1px solid var(--line);margin:1em 0}
        table{border-collapse:collapse;max-width:100%}td,th{vertical-align:top;padding:2px 4px}
        table:has(>thead){margin:.4em 0 1em}
        table:has(>thead)>*>tr>*{border-bottom:1px solid var(--line);padding:5px 10px}
        table:has(>thead)>thead>tr>*{color:var(--muted);font-weight:600}
        pre,code{font:12px/1.5 ui-monospace,monospace}
        pre{background:var(--quiet);border-radius:6px;padding:10px 12px;overflow-x:auto;white-space:pre-wrap}
        blockquote{margin:.4em 0;padding:0 0 0 12px;border-left:2px solid var(--line);color:var(--muted)}
        summary{display:inline-block;list-style:none;cursor:default;margin:.4em 0;padding:0 9px;border-radius:6px;\
        background:var(--quiet);border:1px solid var(--line);color:var(--muted);line-height:1.3}
        summary::-webkit-details-marker{display:none}summary:hover{background:var(--line)}
        .text{white-space:pre-wrap}
        """
    }

    /// What opens a folded quote.
    private static var summary: String {
        "<summary title=\"\(escaped(mailText("mail.message.quote")))\">\u{2022}\u{2022}\u{2022}</summary>"
    }
}

// MARK: - HTML
extension MailBodyDocument {

    /// `html` with every outermost quote folded behind a button. A message that is nothing but a quote stays open.
    static func foldingQuotes(_ html: String) -> String {
        var folded = ""
        var beside = ""
        var depth = 0
        var rest = html.startIndex
        for tag in html.matches(of: /<(\/?)blockquote\b[^>]*>/.ignoresCase()) {
            let isClosing = !tag.output.1.isEmpty
            // A closing tag without its opening one closes nothing.
            if isClosing && depth == 0 { continue }
            let text = html[rest..<tag.range.lowerBound]
            if depth == 0 { beside += text }
            folded += text
            if !isClosing {
                folded += (depth == 0 ? "<details>\(summary)" : "") + tag.output.0
                depth += 1
            } else {
                depth -= 1
                folded += tag.output.0 + (depth == 0 ? "</details>" : "")
            }
            rest = tag.range.upperBound
        }
        guard depth == 0 else { return html }
        beside += html[rest...]
        guard beside.contains(/<img\b/) || !visibleText(beside).isEmpty else { return html }
        return folded + html[rest...]
    }

    private static func visibleText(_ html: String) -> String {
        html.replacing(/<[^>]*>/, with: "").replacing("&nbsp;", with: "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

// MARK: - Text
extension MailBodyDocument {

    /// A plain text with its links and with the quote it ends with folded.
    static func html(ofText text: String) -> String {
        let lines = text.trimmingCharacters(in: .newlines).split(separator: "\n", omittingEmptySubsequences: false)
        guard let start = quoteStart(lines) else { return "<div class=\"text\">\(linked(lines))</div>" }
        return "<div class=\"text\">\(linked(lines[..<start]))</div><details>\(summary)"
            + "<div class=\"text\">\(linked(lines[start...]))</div></details>"
    }

    /// Where the quoted end of a text begins: its lines start with `>`, and the line above them says who wrote them.
    private static func quoteStart(_ lines: [Substring]) -> Int? {
        guard let first = lines.lastIndex(where: { !$0.hasPrefix(">") && !$0.allSatisfy(\.isWhitespace) }) else {
            return nil
        }
        let below = lines[(first + 1)...]
        guard let quote = below.firstIndex(where: { $0.hasPrefix(">") }) else { return nil }
        let isIntroduced = lines[first].trimmingCharacters(in: .whitespaces).hasSuffix(":")
        let start = isIntroduced ? first : quote
        return lines[..<start].allSatisfy { $0.allSatisfy(\.isWhitespace) } ? nil : start
    }

    private static func linked(_ lines: some Sequence<Substring>) -> String {
        let text = lines.joined(separator: "\n").trimmingCharacters(in: .newlines)
        guard let detector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue) else {
            return escaped(text)
        }
        var html = ""
        var rest = text.startIndex
        for match in detector.matches(in: text, range: NSRange(text.startIndex..., in: text)) {
            guard let range = Range(match.range, in: text), let url = match.url, MailLink.opens(url) else { continue }
            html += escaped(text[rest..<range.lowerBound])
            html += "<a href=\"\(escaped(url.absoluteString))\">\(escaped(text[range]))</a>"
            rest = range.upperBound
        }
        return html + escaped(text[rest...])
    }

    private static func escaped(_ text: some StringProtocol) -> String {
        String(text).replacing("&", with: "&amp;").replacing("<", with: "&lt;").replacing(">", with: "&gt;")
            .replacing("\"", with: "&quot;")
    }
}

/// The links of a message the app opens.
enum MailLink {

    static func opens(_ url: URL) -> Bool {
        ["https", "http", "mailto"].contains(url.scheme?.lowercased())
    }

    /// The message a `mailto:` link writes. Its other headers are left out: whom it would copy in secret above all.
    static func letter(_ url: URL) -> MailLetter? {
        guard url.scheme?.lowercased() == "mailto" else { return nil }
        guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return MailLetter() }
        func values(_ name: String) -> [String] {
            (parts.queryItems ?? []).filter { $0.name.lowercased() == name }.compactMap(\.value)
        }
        func addresses(_ lists: [String]) -> [String] {
            lists.flatMap { MailAddressText.recipients(in: $0) }.map(\.address)
        }
        return MailLetter(
            recipients: addresses([parts.path] + values("to")),
            copies: addresses(values("cc")),
            subject: values("subject").first ?? "",
            body: (values("body").first ?? "").replacing("\r\n", with: "\n")
        )
    }
}
