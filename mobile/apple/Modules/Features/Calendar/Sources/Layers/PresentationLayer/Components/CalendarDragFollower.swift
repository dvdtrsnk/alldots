import SwiftUI

/// Where the held block follows the finger to: in minutes of the day and not snapped, and sideways by as far as the
/// finger travelled across the screen. It changes on every frame of a drag, so only the block reads it: the day
/// around it is drawn again only when the snapped place changes.
@MainActor
@Observable
final class CalendarDragFollower {

    var freeStart: Int?
    /// How far the finger travelled sideways since it took hold, in points: the block goes with it, over the hour
    /// labels and off the side of the screen, as the system Calendar's does.
    var freeShiftX: CGFloat = 0

    /// The finger is at `start` minutes of the day and `shiftX` points beside where it took hold; a value that did not
    /// change is not set again, so the block is not drawn again for it.
    func follow(start: Int, shiftX: CGFloat) {
        if freeStart != start { freeStart = start }
        if freeShiftX != shiftX { freeShiftX = shiftX }
    }

    /// The block is let go of and goes back to the place it is laid out at.
    func stop() {
        freeStart = nil
        freeShiftX = 0
    }
}

/// Moves a block from the place it is laid out at to the one its follower names, while it is held.
struct CalendarFollowedBlock: ViewModifier {

    let follower: CalendarDragFollower?
    let start: Int
    let geometry: CalendarGeometry

    func body(content: Content) -> some View {
        let shift = follower?.freeStart.map { geometry.y(minutes: $0) - geometry.y(minutes: start) } ?? 0
        content.offset(x: follower?.freeShiftX ?? 0, y: shift)
    }
}

/// What the system's drag did over the day, queued as it comes; only `CalendarDropPump` follows the queue, so a report
/// draws nothing else again.
@MainActor
@Observable
final class CalendarDropQueue {

    private(set) var version = 0
    @ObservationIgnored private var events: [CalendarDropEvent] = []

    func push(_ event: CalendarDropEvent) {
        events.append(event)
        version += 1
    }

    /// The events since the last drain, in order.
    func drain() -> [CalendarDropEvent] {
        defer { events.removeAll() }
        return events
    }
}

/// Hands the queued reports of the system's drag to the day view, in the view's current state, once per update.
struct CalendarDropPump: View {

    let queue: CalendarDropQueue
    let handle: ([CalendarDropEvent]) -> Void

    var body: some View {
        Color.clear
            .allowsHitTesting(false)
            .onChange(of: queue.version) { handle(queue.drain()) }
    }
}
