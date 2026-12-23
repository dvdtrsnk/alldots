import Foundation

// MARK: - Links from content
extension URL {

    /// Whether the system may open this link of a note, a message or a property: a web page or a new message. The text
    /// of a link can say anything and its address come from anyone, so a file, a server or another app is never opened
    /// from one.
    public var isOpenable: Bool { ["http", "https", "mailto"].contains(scheme?.lowercased()) }
}
