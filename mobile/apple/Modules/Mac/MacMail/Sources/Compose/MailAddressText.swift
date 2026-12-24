import CoreKit
import Foundation

/// Reads the recipients a person typed or pasted: `petr@novak.cz`, `Petr Novák <petr@novak.cz>`, several of them after
/// commas, semicolons or on lines. Whether a text is an address is the shared layer's to say.
enum MailAddressText {

    static func recipients(in text: String) -> [MailRecipient] {
        parts(of: text).compactMap { part in
            let part = part.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !part.isEmpty else { return nil }
            guard let named = part.wholeMatch(of: /(.*?)\s*<([^<>]+)>/) else {
                return MailRecipient(name: "", address: part)
            }
            let name = named.output.1.trimmingCharacters(in: CharacterSet(charactersIn: " \"'"))
            return MailRecipient(name: name, address: named.output.2.trimmingCharacters(in: .whitespaces))
        }
    }

    /// Whether `text` holds a separator, after which another recipient begins.
    static func isSeparated(_ text: String) -> Bool { parts(of: text).count > 1 }

    /// `text` between its separators. One in a quoted name, `"Novák, Petr" <petr@novak.cz>`, belongs to the name.
    private static func parts(of text: String) -> [Substring] {
        var isQuoted = false
        return text.split(omittingEmptySubsequences: false) { character in
            if character == "\"" { isQuoted.toggle() }
            if character.isNewline { isQuoted = false }
            return character.isNewline || !isQuoted && (character == "," || character == ";")
        }
    }
}

// MARK: - Action
extension MailRecipient {

    var label: String { name.isEmpty ? address : name }

    /// The action that adds this recipient after the shared layer checked the address.
    func adding(to field: MailRecipientField) -> MailComposeAction {
        hasValidAddress && !name.isEmpty
            ? .addRecipient(name: name, address: address, field: field)
            : .addAddress(address, field: field)
    }
}
