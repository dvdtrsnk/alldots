import DesignSystem
import MacKit
import SwiftUI

/// One address or number of a person.
enum ContactLine {

    /// The property of the addresses; the numbers have their own.
    static let emails = "emails"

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
