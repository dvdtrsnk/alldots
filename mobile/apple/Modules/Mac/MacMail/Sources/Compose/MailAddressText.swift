import CoreKit
import Foundation

/// Reads the recipients a person typed or pasted: `petr@novak.cz`, `Petr Novák <petr@novak.cz>`, several of them after
/// commas, semicolons or on lines. Whether a text is an address is the shared layer's to say.
enum MailAddressText {

    static let separators: Set<Character> = [",", ";", "\n"]

    static func recipients(in text: String) -> [MailRecipient] {
        text.split(whereSeparator: separators.contains).compactMap { part in
            let part = part.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !part.isEmpty else { return nil }
            guard let named = part.wholeMatch(of: /(.*?)\s*<([^<>]+)>/) else {
                return MailRecipient(name: "", address: part)
            }
            let name = named.output.1.trimmingCharacters(in: CharacterSet(charactersIn: " \"'"))
            return MailRecipient(name: name, address: named.output.2.trimmingCharacters(in: .whitespaces))
        }
    }
}

// MARK: - Action
extension MailRecipient {

    var label: String { name.isEmpty ? address : name }

    var looksLikeAnAddress: Bool { address.wholeMatch(of: /[^\s@]+@[^\s@]+/) != nil }

    /// The action that adds this recipient after the shared layer checked the address.
    func adding(to field: MailRecipientField) -> MailComposeAction {
        looksLikeAnAddress && !name.isEmpty
            ? .addRecipient(name: name, address: address, field: field)
            : .addAddress(address, field: field)
    }
}
