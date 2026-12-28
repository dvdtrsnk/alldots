import CoreKit
import DesignSystem
import SwiftUI

/// Where the open card stands against the keyboard, everything measured down the screen.
enum CardReveal {

    /// Where in the card the person writes.
    enum Writing {
        case title
        case notesEnd
        case withinNotes
    }

    /// The edges the open card is shown between.
    struct Edges: Equatable {
        /// Where the list begins under the navigation bar.
        var listTop: CGFloat = 0
        /// Where the list ends above the bars under it.
        var listBottom: CGFloat = 0
        /// Where the keyboard begins; without one, where the bars at the bottom of the screen do.
        var keyboardTop: CGFloat = 0

        /// How much of the list's end the keyboard covers.
        var keyboardOverlap: CGFloat { max(0, listBottom - keyboardTop) }

        private var visibleBottom: CGFloat { min(listBottom, keyboardTop) }

        /// Whether the bottom of `card` is under the keyboard, or under a bar that stands on it. A card that is in
        /// view is never covered.
        func cover(_ card: CGRect) -> Bool {
            card.maxY > visibleBottom + 1
        }

        /// The edge of the card to bring into view: its bottom, which shows all of it. A card taller than the room
        /// above the keyboard shows the end the person writes at, and stays where it is while they write between.
        func anchor(for card: CGRect, writing: Writing) -> UnitPoint? {
            guard card.height > visibleBottom - listTop else { return .bottom }
            return switch writing {
            case .title: .top
            case .notesEnd: .bottom
            case .withinNotes: nil
            }
        }
    }

    /// The identity of the row that holds the open card. A `List` finds a row of a `ForEach` by the identity it has
    /// there, not by an `id(_:)` inside it: a task in the groups by its key in the reorderable rows, a task created a
    /// moment ago, which is `pinned`, by its own id. The card of a new task is no row of a `ForEach`. The identity
    /// keeps its own type, because the `List` does not find the key inside an `AnyHashable`.
    static func rowId(of target: TasksScreen.EditSession.Target, pinned: Set<String>) -> any Hashable {
        switch target {
        case .new: return TasksScreen.newCardId
        case .existing(let row) where pinned.contains(row.id): return row.id
        case .existing(let row): return ReorderLayout<TaskSectionKind, String>.Key.item(row.id)
        }
    }

    /// Whether the change from `old` to `new` was made at the end of the notes: something added or deleted there.
    static func changesNotesEnd(from old: TaskDraft?, to new: TaskDraft?) -> Bool {
        guard let old = old?.notes, let new = new?.notes, old != new else { return false }
        return new.hasPrefix(old) || old.hasPrefix(new)
    }
}

// MARK: - The open card above the keyboard
extension TasksScreen {

    /// The list with room for the keyboard at its end, which scrolls the open card above the keyboard when something
    /// puts it under it, and again when the list gets that room or its rows change, which can end a scroll short.
    func endingAboveKeyboard(_ proxy: ScrollViewProxy, _ list: some View) -> some View {
        list
            // A `List` leaves content margins out when it scrolls to a row, and counts its safe area.
            .safeAreaPadding(.bottom, edges.keyboardOverlap)
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { frame in
                edges.listTop = frame.minY
                edges.listBottom = frame.maxY
            }
            .onScrollPhaseChange { _, phase in
                scrollPhase = phase
                if phase == .idle { isCardLeft = isCardCovered }
            }
            .onScrollGeometryChange(for: CGFloat.self) { $0.contentInsets.bottom } action: { _, _ in
                revealCard(proxy)
            }
            .onChange(of: isCardCovered) { _, covered in
                if !covered { isCardLeft = false }
                revealCard(proxy)
            }
            .onChange(of: cardFrame.height.rounded()) { _, _ in revealCard(proxy) }
            .onChange(of: viewModel.state.groups) { _, _ in revealCard(proxy) }
            .onChange(of: focus) { _, _ in isNotesEndWritten = false }
            .onChange(of: session?.draft) { old, new in
                isNotesEndWritten = CardReveal.changesNotesEnd(from: old, to: new)
                isCardLeft = false
                revealCard(proxy)
            }
    }

    /// The card, with its place on the screen kept so that it can be scrolled above the keyboard. The rows of a `List`
    /// cannot see a coordinate space named around it, so the place is global.
    func tracked(_ card: TaskEditorCard) -> some View {
        card.onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { cardFrame = $0 }
    }

    /// Fills the screen down to the keyboard, which the list itself reaches under, to tell where the keyboard begins.
    var keyboardEdge: some View {
        Color.clear.onGeometryChange(for: CGFloat.self) { $0.frame(in: .global).maxY } action: { bottom in
            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.25)) { edges.keyboardTop = bottom }
        }
    }

    /// Whether the keyboard is up and the bottom of the open card is under it.
    private var isCardCovered: Bool { session != nil && isKeyboardVisible && edges.cover(cardFrame) }

    private var writing: CardReveal.Writing {
        guard focus == .notes else { return .title }
        return isNotesEndWritten ? .notesEnd : .withinNotes
    }

    /// Scrolls the open card above the keyboard when its bottom is under it, and does nothing otherwise, so a card
    /// that is in view stays where it is, and so does one the person scrolls away until they write in it again.
    private func revealCard(_ proxy: ScrollViewProxy) {
        guard isCardCovered, scrollPhase == .idle, !isCardLeft, let target = session?.target,
            let anchor = edges.anchor(for: cardFrame, writing: writing)
        else { return }
        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.25)) {
            proxy.scrollTo(CardReveal.rowId(of: target, pinned: pinnedIds), anchor: anchor)
        }
    }
}
