import Foundation

/// The shortcut triggers of the debug tool: notifications the developer posts at a moment of their choosing, so a
/// shortcut can be tried without moving a night of the sleep plan. They are built like the notifications of the real
/// triggers, whose body ends with the code in parentheses, which is what a shortcut filters on. Their codes (`D-1`) and
/// identifiers (`debugtrigger.`) have a form no real trigger has, so no shortcut of a real trigger reacts to them and
/// a reconcile of the real triggers never removes them.
public enum DebugTriggerPlan {

    /// The identifier prefix of the notifications of the debug triggers.
    public static let identifierPrefix = "debugtrigger."

    /// The codes a debug shortcut is bundled for, each as `D-` and a number, which no real trigger code is.
    public static let codes = (1...6).map { "D-\($0)" }

    /// The identifier of the notification of `code` at `date`, whole seconds as the system's calendar trigger holds
    /// them, so a code posted twice for the same second is one notification.
    public static func identifier(code: String, at date: Date) -> String {
        "\(identifierPrefix)\(code).\(Int(date.timeIntervalSince1970))"
    }

    /// The code a debug trigger's notification `identifier` carries, or nil when it is not one.
    public static func code(ofIdentifier identifier: String) -> String? {
        guard identifier.hasPrefix(identifierPrefix) else { return nil }
        let rest = identifier.dropFirst(identifierPrefix.count)
        guard let end = rest.lastIndex(of: ".") else { return nil }
        let code = String(rest[rest.startIndex..<end])
        return codes.contains(code) ? code : nil
    }

    /// The text of the notification: `line` and the code in parentheses, as the real triggers' body is.
    public static func body(line: String, code: String) -> String {
        "\(line) (\(code))"
    }

    /// `date` in whole seconds, or nil when it is not after `now`, which the system would not post.
    public static func moment(at date: Date, after now: Date) -> Date? {
        let whole = Date(timeIntervalSince1970: date.timeIntervalSince1970.rounded(.down))
        return whole > now ? whole : nil
    }
}
