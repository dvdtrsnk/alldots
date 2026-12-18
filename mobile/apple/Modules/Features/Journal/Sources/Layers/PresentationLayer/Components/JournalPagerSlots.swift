import CoreKit
import SwiftUI

/// The decisions of the pager that depend on nothing but numbers.
enum JournalPagerRules {

    /// How far the finger has to take the page, as a share of its width, and how fast a flick has to be, in points a
    /// second, as the calendar's day.
    static let turnShare: CGFloat = 0.35
    static let flickSpeed: CGFloat = 500

    /// The turn a finger that lifts with the page moved by `offset` at `speed` asks for: `1` to the next period (the
    /// page moved left), `-1` to the one before, `nil` to spring back. It turns past `turnShare` of `width`, or after
    /// a flick faster than `flickSpeed` the way the page moved.
    static func turn(offset: CGFloat, width: CGFloat, speed: CGFloat) -> Int? {
        guard width > 0, offset != 0 else { return nil }
        let isFar = abs(offset) > width * turnShare
        let isFlick = abs(speed) > flickSpeed && offset * speed > 0
        guard isFar || isFlick else { return nil }
        return offset < 0 ? 1 : -1
    }

    /// How far ahead, in seconds, a finger that caught a turn under way carries the pages on at its speed.
    static let projection: CGFloat = 0.12

    /// The turn a finger that caught a turn under way asks for when it lifts with the pages `offset` from their
    /// resting place at `speed`: the page the pages come to rest on, once the finger's speed has carried them on, is
    /// `1` the next period, `-1` the one before, `nil` the period they stand on (`nil` to spring back).
    static func turn(caught offset: CGFloat, width: CGFloat, speed: CGFloat) -> Int? {
        guard width > 0 else { return nil }
        let projected = offset + speed * projection
        let steps = Int(max(-1, min(1, (-projected / width).rounded())))
        return steps == 0 ? nil : steps
    }

    /// The places of the three slots (`-1`, `0` and `1`) once the pages moved `steps` places on: the slot that came is
    /// in view, and the one that left the view on one side goes round to the other.
    static func places(_ places: [Int], afterTurning steps: Int) -> [Int] {
        places.map { place in
            let moved = place - steps
            return moved < -1 ? moved + 3 : moved > 1 ? moved - 3 : moved
        }
    }
}

/// The three slots of the pager, side by side: where each lies (`places`: `-1` before the page in view, `0` in view,
/// `1` after it), which one shows the diary's state (`liveSlot`), what the others keep through a turn (`kept`), and
/// the turn under way (`turning`), until its pages come to rest.
struct JournalPagerSlots: Equatable {

    var places = [-1, 0, 1]
    var liveSlot = 1
    var kept: [Int: JournalState] = [:]
    var turning: UUID?
    /// The period a turn went to before it was read: the live slot shows nothing until the diary shows it.
    var awaiting: JournalSelection?

    /// What `slot` shows. The live slot shows `held` (the page before a turn asked for starts) or `current`, but a page
    /// a turn brought keeps what it was drawn with until `current` shows the same period. A slot kept through a turn
    /// shows what it keeps; the others show the period beside the page in view, once it has been read.
    func state(of slot: Int, current: JournalState, held: JournalState?) -> JournalState? {
        if slot == liveSlot {
            if let drawn = kept[slot], current.shown != drawn.shown { return drawn }
            if let awaiting, current.shown != awaiting { return nil }
            return held ?? current
        }
        if let kept = kept[slot] { return kept }
        let inView = held ?? current
        switch places[slot] {
        case -1: return inView.before.map(inView.showing)
        case 1: return inView.after.map(inView.showing)
        default: return nil
        }
    }

    /// The page of `target`, when no turn is under way and the slot on the side `steps` points to already shows it.
    func drawn(steps: Int, target: JournalSelection, current: JournalState, held: JournalState?) -> JournalState? {
        guard turning == nil, let slot = places.firstIndex(of: steps),
              let state = state(of: slot, current: current, held: held), state.shown == target else { return nil }
        return state
    }

    /// Starts turn `id` `steps` places on: the live slot keeps `leaving`, the slot on that side becomes the live one
    /// and keeps `ready` (the page already drawn there, if any). `false` when there is no slot on that side.
    mutating func begin(
        _ id: UUID,
        steps: Int,
        leaving: JournalState,
        ready: JournalState?,
        target: JournalSelection? = nil
    ) -> Bool {
        guard let incoming = places.firstIndex(of: steps) else { return false }
        kept[liveSlot] = leaving
        kept[incoming] = ready
        liveSlot = incoming
        turning = id
        awaiting = ready == nil ? target : nil
        return true
    }

    /// The pages came to rest `steps` places on: the slots take their new places and keep nothing.
    mutating func settle(movedBy steps: Int) {
        turning = nil
        places = JournalPagerRules.places(places, afterTurning: steps)
        kept = [:]
    }
}
