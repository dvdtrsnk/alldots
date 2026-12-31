import Foundation

extension URL {

    /// Whether the system may open this link of a note, a message or a property: a web page or a new message. The text
    /// of a link can say anything and its address come from anyone, so a file, a server or another app is never opened
    /// from one.
    public var isOpenable: Bool { ["http", "https", "mailto"].contains(scheme?.lowercased()) }

    /// Whether the system may open this link of an answer of Semp: what `isOpenable` allows, and a phone number.
    public var isOpenableInAnswer: Bool { isOpenable || scheme?.lowercased() == "tel" }
}
