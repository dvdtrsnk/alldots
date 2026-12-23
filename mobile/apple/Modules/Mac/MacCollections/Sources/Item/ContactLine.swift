import DesignSystem
import MacKit
import SwiftUI

/// The lines of a person's addresses and numbers, one each.
enum ContactLine {

    static let emails = "emails"
    static let phones = "phones"

    static func isContact(_ propertyKey: String) -> Bool { propertyKey == emails || propertyKey == phones }

    static func lines(of text: String) -> [String] {
        text.split { $0.isNewline || $0 == "," || $0 == ";" }
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty }
    }

    /// The address that writes to or calls `line`; nil when it holds neither.
    static func url(of line: String, isMail: Bool) -> URL? {
        if isMail {
            let address = line.split { $0.isWhitespace || "<>()".contains($0) }.first { $0.contains("@") }
            return address.flatMap { address in
                var link = URLComponents()
                link.scheme = "mailto"
                link.path = String(address)
                return link.url
            }
        }
        let digits = line.filter { $0.isNumber || $0 == "+" }
        return digits.count < 3 ? nil : URL(string: "tel:" + digits)
    }
}

struct ContactLink: View {

    let line: String
    let isMail: Bool

    var body: some View {
        if let url = ContactLine.url(of: line, isMail: isMail) {
            Link(destination: url) { Text(verbatim: line).font(MacTypography.body) }
                .foregroundStyle(Theme.Colors.appAccent)
                .pointerStyle(.link)
        } else {
            Text(verbatim: line).font(MacTypography.body)
        }
    }
}
