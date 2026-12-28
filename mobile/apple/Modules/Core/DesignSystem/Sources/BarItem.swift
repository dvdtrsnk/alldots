import SwiftUI

// MARK: - Bar item
/// One trailing item of a pushed screen's navigation bar: an icon button or an icon that opens a menu. A screen lists
/// its items with `trailingBarItems(_:)`, in the order they read from left to right.
public struct BarItem {

    // MARK: - Kind
    enum Kind {
        case action(@MainActor () -> Void)
        case menu([BarMenuEntry])
    }

    // MARK: - Properties
    /// Names the item for accessibility and UI tests, and tells it apart from its siblings.
    public let id: String
    /// What the item does, for VoiceOver.
    public let label: String
    public let systemImage: String
    /// A colour that replaces the label colour the bar draws its items in.
    public let tint: Color?
    public let isEnabled: Bool
    /// Whether the item stands out as the screen's main action, in the app's accent colour.
    public let isProminent: Bool
    let kind: Kind

    // MARK: - Init
    public static func button(
        id: String,
        label: String,
        systemImage: String,
        tint: Color? = nil,
        isEnabled: Bool = true,
        isProminent: Bool = false,
        action: @escaping @MainActor () -> Void
    ) -> BarItem {
        BarItem(
            id: id,
            label: label,
            systemImage: systemImage,
            tint: tint,
            isEnabled: isEnabled,
            isProminent: isProminent,
            kind: .action(action)
        )
    }

    public static func menu(
        id: String,
        label: String,
        systemImage: String,
        tint: Color? = nil,
        isEnabled: Bool = true,
        entries: [BarMenuEntry]
    ) -> BarItem {
        BarItem(
            id: id,
            label: label,
            systemImage: systemImage,
            tint: tint,
            isEnabled: isEnabled,
            isProminent: false,
            kind: .menu(entries)
        )
    }
}

// MARK: - Menu entry
/// One entry of a bar item's menu: an action, which may carry a checkmark, or a group of entries.
public struct BarMenuEntry {

    // MARK: - Kind
    enum Kind {
        case action(@MainActor () -> Void)
        case group(inline: Bool, [BarMenuEntry])
    }

    // MARK: - Properties
    /// Tells the entry apart from its siblings.
    let id: String
    let title: String
    let systemImage: String?
    let isDestructive: Bool
    /// Whether the entry shows a checkmark; `nil` for an entry that is not a choice.
    let isSelected: Bool?
    /// What VoiceOver reads where the title says less than the entry shows.
    let accessibilityLabel: String?
    let kind: Kind

    // MARK: - Init
    public static func action(
        _ title: String,
        id: String? = nil,
        systemImage: String? = nil,
        isDestructive: Bool = false,
        isSelected: Bool? = nil,
        accessibilityLabel: String? = nil,
        action: @escaping @MainActor () -> Void
    ) -> BarMenuEntry {
        BarMenuEntry(
            id: id ?? title,
            title: title,
            systemImage: systemImage,
            isDestructive: isDestructive,
            isSelected: isSelected,
            accessibilityLabel: accessibilityLabel,
            kind: .action(action)
        )
    }

    /// Entries under a title that open as a submenu, or that sit in the menu itself, set apart by a divider, when
    /// `inline` is true.
    public static func group(
        _ title: String,
        id: String? = nil,
        systemImage: String? = nil,
        inline: Bool = false,
        entries: [BarMenuEntry]
    ) -> BarMenuEntry {
        BarMenuEntry(
            id: id ?? title,
            title: title,
            systemImage: systemImage,
            isDestructive: false,
            isSelected: nil,
            accessibilityLabel: nil,
            kind: .group(inline: inline, entries)
        )
    }
}

// MARK: - Signature
extension BarItem {

    /// What the bar draws for the items, without their closures: two lists with the same signature look the same, so
    /// a screen that only has new closures leaves the bar, and a menu that is open in it, untouched.
    static func signature(of items: [BarItem]) -> String {
        items.map { item in
            let tint = item.tint.map { String(describing: $0) } ?? ""
            let head = "\(item.id)|\(item.label)|\(item.systemImage)|\(tint)|\(item.isEnabled)|\(item.isProminent)"
            switch item.kind {
            case .action: return head
            case .menu(let entries): return "\(head)[\(BarMenuEntry.signature(of: entries))]"
            }
        }.joined(separator: ";")
    }
}

// MARK: - Menu signature
extension BarMenuEntry {

    static func signature(of entries: [BarMenuEntry]) -> String {
        entries.map { entry in
            let head = "\(entry.id)|\(entry.title)|\(entry.systemImage ?? "")|\(entry.isDestructive)"
                + "|\(entry.isSelected.map(String.init) ?? "")|\(entry.accessibilityLabel ?? "")"
            switch entry.kind {
            case .action: return head
            case .group(let inline, let children): return "\(head)|\(inline)[\(signature(of: children))]"
            }
        }.joined(separator: ";")
    }

    /// The handlers of the entries under `prefix`, by the path of each.
    @MainActor
    static func handlers(of entries: [BarMenuEntry], under prefix: String) -> [String: @MainActor () -> Void] {
        var result: [String: @MainActor () -> Void] = [:]
        for entry in entries {
            let path = "\(prefix)/\(entry.id)"
            switch entry.kind {
            case .action(let run): result[path] = run
            case .group(_, let children): result.merge(handlers(of: children, under: path)) { current, _ in current }
            }
        }
        return result
    }
}

// MARK: - Handlers
extension BarItem {

    /// The handlers of the items, by the path of each: the item's id, then the ids of the entries down to the one
    /// that runs.
    @MainActor
    static func handlers(of items: [BarItem]) -> [String: @MainActor () -> Void] {
        var result: [String: @MainActor () -> Void] = [:]
        for item in items {
            switch item.kind {
            case .action(let run): result[item.id] = run
            case .menu(let entries):
                result.merge(BarMenuEntry.handlers(of: entries, under: item.id)) { current, _ in current }
            }
        }
        return result
    }
}
