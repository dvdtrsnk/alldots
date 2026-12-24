import Foundation

/// The links of a message that write another one.
enum MailLink {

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
