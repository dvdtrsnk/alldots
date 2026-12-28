import AppKit
import SwiftUI

/// The selection of a list and the row the keyboard is on, with the rules of a Mac list: a click selects one row, ⌘
/// adds or takes one away, ⇧ selects a range from the last row clicked, the arrows move and ⇧ with them extends. It
/// is a value: a page keeps it in `@State` and tells it the rows in their order with every call.
public struct MacListCursor<ID: Hashable>: Equatable {

    // MARK: - Properties
    public private(set) var selected: Set<ID>
    /// The row the keyboard is on, the last one clicked or moved to.
    public private(set) var current: ID?
    /// The row a range starts from.
    private var anchor: ID?

    // MARK: - Init
    public init(_ current: ID? = nil) {
        self.current = current
        anchor = current
        selected = current.map { [$0] } ?? []
    }

    // MARK: - Reading
    public func isSelected(_ id: ID) -> Bool { selected.contains(id) }

    /// The selected rows in the order of the list.
    public func selection(in ids: [ID]) -> [ID] { ids.filter(selected.contains) }

    // MARK: - Changing
    /// Selects `id` alone.
    public mutating func select(_ id: ID?) { self = MacListCursor(id) }

    public mutating func clear() { self = MacListCursor() }

    /// A click on `id` with the modifier keys `modifiers`.
    public mutating func click(_ id: ID, in ids: [ID], modifiers: NSEvent.ModifierFlags = []) {
        if modifiers.contains(.shift), let anchor, let range = Self.range(from: anchor, to: id, in: ids) {
            selected = Set(range)
            current = id
        } else if modifiers.contains(.command) {
            if selected.contains(id) { selected.remove(id) } else { selected.insert(id) }
            current = id
            anchor = id
        } else {
            select(id)
        }
    }

    /// Moves `steps` rows down, up for a negative number, and stops at the ends; `extending` keeps the range from the
    /// anchor. Without a current row it starts at the end it comes from.
    public mutating func move(_ steps: Int, in ids: [ID], extending: Bool = false) {
        guard !ids.isEmpty else { return }
        let target: Int
        if let current, let index = ids.firstIndex(of: current) {
            target = min(max(index + steps, 0), ids.count - 1)
        } else {
            // The first press lands on the end it comes from; one over the whole list, Home or End, on the end it goes
            // to.
            let isJump = abs(steps) >= ids.count
            target = (steps > 0) == isJump ? ids.count - 1 : 0
        }
        let id = ids[target]
        if extending, let anchor, let range = Self.range(from: anchor, to: id, in: ids) {
            selected = Set(range)
            current = id
        } else {
            select(id)
        }
    }

    public mutating func selectAll(in ids: [ID]) {
        selected = Set(ids)
        current = current ?? ids.first
        anchor = ids.first
    }

    /// Follows a list whose rows changed from `old` to `ids`: rows that are gone leave the selection, and a current row
    /// that is gone hands over to the one that took its place, so deleting row after row keeps going.
    public mutating func follow(from old: [ID], to ids: [ID]) {
        let present = Set(ids)
        selected.formIntersection(present)
        if let anchor, !present.contains(anchor) { self.anchor = nil }
        guard let lost = current, !present.contains(lost) else { return }
        guard let index = old.firstIndex(of: lost), !ids.isEmpty else { return clear() }
        let next = old[index...].first(where: present.contains) ?? ids.last
        if selected.isEmpty { select(next) } else { current = next }
    }

    // MARK: - Private
    private static func range(from start: ID, to end: ID, in ids: [ID]) -> ArraySlice<ID>? {
        guard let first = ids.firstIndex(of: start), let last = ids.firstIndex(of: end) else { return nil }
        return ids[min(first, last)...max(first, last)]
    }
}

// MARK: - Keys
extension MacListCursor {

    /// Takes the key `press` over the rows `ids`; `toggles` and `deletes` say whether the page has these actions.
    mutating func take(_ press: MacKeyPress, in ids: [ID], toggles: Bool, deletes: Bool) -> MacListKeyUse<ID> {
        let selection = selection(in: ids)
        switch press.key {
        case .upArrow where !press.isCommand: move(-1, in: ids, extending: press.isShift)
        case .downArrow where !press.isCommand: move(1, in: ids, extending: press.isShift)
        case .home: move(-ids.count, in: ids, extending: press.isShift)
        case .end: move(ids.count, in: ids, extending: press.isShift)
        case .character("a") where press.isCommand: selectAll(in: ids)
        case .escape where !selection.isEmpty: clear()
        case .return where press.isPlain:
            guard let current, ids.contains(current) else { return .unused }
            return .open(current)
        case .space where press.isPlain && toggles && !selection.isEmpty: return .toggle(selection)
        case .delete where !press.isShift && !press.isOption && !press.isControl && deletes && !selection.isEmpty:
            return .delete(selection)
        case .upArrow, .downArrow, .leftArrow, .rightArrow, .return, .escape, .space, .tab, .delete, .pageUp,
             .pageDown, .character: return .unused
        }
        return .moved
    }
}

// MARK: - Key use
/// What a key pressed over a list asks of its page.
enum MacListKeyUse<ID: Hashable>: Equatable {

    /// The list has no use for the key, which goes on to the page and the menu.
    case unused
    /// The cursor or the selection took it.
    case moved
    case open(ID)
    case toggle([ID])
    case delete([ID])
}

// MARK: - Modifier
extension View {

    /// Moves `cursor` over the rows `ids` with the keyboard: ↑ ↓ and Home, End, with ⇧ extending, ⌘A all, Escape none;
    /// Return opens the current row, Space toggles and ⌫ (with or without ⌘) deletes the selection where the page gives
    /// the action. The page scrolls to `cursor.current` itself, with a `ScrollViewReader`.
    public func macListKeys<ID: Hashable>(
        _ cursor: Binding<MacListCursor<ID>>,
        ids: [ID],
        isEnabled: Bool = true,
        onOpen: @escaping @MainActor (ID) -> Void,
        onToggle: (@MainActor ([ID]) -> Void)? = nil,
        onDelete: (@MainActor ([ID]) -> Void)? = nil
    ) -> some View {
        onMacKeyDown(isEnabled: isEnabled) { press in
            switch cursor.wrappedValue.take(press, in: ids, toggles: onToggle != nil, deletes: onDelete != nil) {
            case .unused: return false
            case .moved: break
            case .open(let id): onOpen(id)
            case .toggle(let selection): onToggle?(selection)
            case .delete(let selection): onDelete?(selection)
            }
            return true
        }
        .onChange(of: ids) { old, new in cursor.wrappedValue.follow(from: old, to: new) }
    }
}
