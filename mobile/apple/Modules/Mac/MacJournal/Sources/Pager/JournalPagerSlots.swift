import CoreKit

/// The three slots of the pager: where each lies (`places`: `-1` before the page in view, `0` in view, `1` after it),
/// which one is in view (`live`) and what the others keep through a turn. The live slot shows the diary; the slots
/// beside it show the periods beside the shown one once they have been read, so a turn to one of them starts with its
/// page already drawn. A turn makes the slot on its side the live one, and when its pages rest the slots go round. A
/// slot keeps its identity all along, and with it the views of the page it shows.
struct JournalPagerSlots: Equatable {

    // MARK: - Properties
    private(set) var places = [-1, 0, 1]
    private(set) var live = 1
    private(set) var turning: JournalTurnWay?
    private var kept: [Int: JournalPeriodContent] = [:]
    /// The period a turn left before the diary followed it: what the diary shows until then is not the new page.
    private var left: JournalSelection?

    // MARK: - Reading
    /// What `slot` shows while the diary is in `state`; nil for a period not read yet.
    func content(of slot: Int, in state: JournalState) -> JournalPeriodContent? {
        if slot == live { return liveContent(in: state) }
        if let kept = kept[slot] { return kept }
        guard let shown = state.shown, liveContent(in: state)?.shown == shown else { return nil }
        return places[slot] < 0 ? state.before : state.after
    }

    private func liveContent(in state: JournalState) -> JournalPeriodContent? {
        // The page a turn brought keeps what it was drawn with until the diary shows the same period.
        if let drawn = kept[live], state.shown != drawn.shown { return drawn }
        guard state.shown == state.selection, state.selection != left else { return nil }
        return state.content
    }

    // MARK: - Turning
    /// Starts a turn from the diary in `state`: the page in view stays as it is and the slot on the side of `way`
    /// comes, with the page of `target` when that is what it shows already.
    mutating func begin(_ way: JournalTurnWay, from state: JournalState, to target: JournalSelection?) {
        guard let coming = places.firstIndex(of: way.side) else { return }
        let ready = way.isSideways ? content(of: coming, in: state) : nil
        let leaving = content(of: live, in: state)
        kept = [:]
        kept[live] = leaving
        if let ready, target == nil || ready.shown == target { kept[coming] = ready }
        left = leaving?.shown
        live = coming
        turning = way
    }

    /// The pages came to rest: the slots take their new places.
    mutating func settle() {
        guard let way = turning else { return }
        turning = nil
        kept = kept.filter { $0.key == live }
        places = places.map { place in
            let moved = place - way.side
            return abs(moved) > 1 ? moved - 3 * moved.signum() : moved
        }
    }

    /// The diary went on to `state`.
    mutating func follow(_ state: JournalState) {
        if state.selection != left { left = nil }
        if turning == nil, let drawn = kept[live], state.shown == drawn.shown { kept = [:] }
    }
}

// MARK: - Shown period
extension JournalState {

    /// What the diary shows, as one value like the periods beside it.
    var content: JournalPeriodContent? {
        shown.map {
            JournalPeriodContent(
                shown: $0,
                page: page,
                weeks: weeks,
                quarters: quarters,
                events: events,
                birthdays: birthdays,
                inbox: inbox,
                unavailableProjects: unavailableProjects
            )
        }
    }
}
