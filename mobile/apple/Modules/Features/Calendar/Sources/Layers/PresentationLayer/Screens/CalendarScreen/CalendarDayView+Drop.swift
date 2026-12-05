import CoreKit
import Foundation
import SwiftUI

// MARK: - The system's drag
extension CalendarDayView {

    /// The drop target of the day view: the whole calendar under the navigation bar, the header with the all-day row
    /// included. The system keeps the first target it was given, so its closures only queue what happened, and the
    /// view handles it in its current state; they read nothing but the view's own state, which stays current.
    var dropTarget: CalendarDayDrop {
        CalendarDayDrop(
            onEnter: { location in
                tapsHeldBackUntil = .distantFuture
                dropQueue.push(CalendarDropEvent(kind: .entered, location: location))
            },
            onMove: { location in
                // The system reports the finger many times a second, also while it rests; the view is redrawn only when
                // the finger or the day under it moved.
                let top = frames.content.minY
                if location != frames.reportedLocation || top != frames.dropContentTop {
                    frames.reportedLocation = location
                    frames.dropContentTop = top
                    dropQueue.push(CalendarDropEvent(kind: .moved, location: location))
                }
                // Over the week the item leaves the day: nothing takes it there.
                if location.y < allDayZoneTop { return DropProposal(operation: .cancel) }
                return DropProposal(operation: carry?.item.editable == false ? .forbidden : .move)
            },
            onExit: {
                tapsHeldBackUntil = Date().addingTimeInterval(Self.tapHoldBack)
                dropQueue.push(CalendarDropEvent(kind: .exited, location: nil))
            },
            onDrop: { location, providers in
                tapsHeldBackUntil = Date().addingTimeInterval(Self.tapHoldBack)
                guard location.y >= allDayZoneTop else {
                    dropQueue.push(CalendarDropEvent(kind: .exited, location: nil))
                    return false
                }
                guard let carry else { return dropFromElsewhere(at: location, providers: providers) }
                dropQueue.push(CalendarDropEvent(kind: .dropped, location: location))
                return carry.moved && carry.item.editable
            }
        )
    }

    /// How long after a drag ends a tap on an item is no tap.
    static var tapHoldBack: TimeInterval { 0.4 }

    /// Handles what the system's drag did over the day since the view last looked, in order.
    func handleDropEvents(_ events: [CalendarDropEvent]) {
        guard !events.isEmpty else { return }
        for event in events {
            switch event.kind {
            case .entered: dragEntered(at: event.location ?? .zero)
            case .moved: dragMoved(to: event.location ?? .zero)
            case .exited: dragExited()
            case .dropped: dropped(at: event.location ?? .zero)
            case .ended: dragEnded()
            }
        }
    }

    /// A drag of an item came over the day: one that lifts from it, which the item reports as it lifts where the
    /// system tells, and which is otherwise the item under the finger; or one that left and comes back. The contents
    /// of a drag are read only at its drop, so a drag from another window is known only then.
    func dragEntered(at location: CGPoint) {
        frames.dropLocation = location
        // A task lifted out of its event is placed where it is dropped; meanwhile its preview shows where that is.
        if let rowDrag {
            rowCarry.carry(rowDrag, at: location)
            return
        }
        if let lifted, Date().timeIntervalSince(lifted.time) < Self.liftWindow {
            self.lifted = nil
            carryDragged(lifted.itemId, liftedAt: lifted.location)
        } else if let reentry {
            carryDragged(reentry.itemId)
        } else if let itemId = itemId(at: location) {
            carryDragged(itemId)
        }
    }

    /// The item drawn at `location`: of overlapping blocks, the one that starts later, which lies over the other.
    func itemId(at location: CGPoint) -> String? {
        itemFrames.filter { $0.value.contains(location) }.max { $0.value.minY < $1.value.minY }?.key
    }

    /// How long after an item reports its lift the drag can still be taken as the one that lifted it, in seconds.
    static var liftWindow: TimeInterval { 2 }

    /// The task row of an event under a finger at `location`, if any: a row reaches a little above and below its
    /// words, so it is easy to hold, and where two reach over each other the nearer one is taken.
    func taskRow(at location: CGPoint) -> CalendarTaskRowFrame? {
        taskRowFrames.values
            .filter { $0.frame.insetBy(dx: 0, dy: -Self.taskRowSlack).contains(location) }
            .min { abs($0.frame.midY - location.y) < abs($1.frame.midY - location.y) }
    }

    /// How far above and below its words a task row of an event can be held.
    static var taskRowSlack: CGFloat { 6 }

    func rowFrame(of taskId: String) -> CGRect? {
        taskRowFrames.values.first { $0.taskId == taskId }?.frame
    }

    /// An item lifts into a drag under a finger at `location`: it is held, selected with its menu, and the drag that
    /// comes over the day carries it with the finger where it took hold.
    func noteLift(of item: CalendarItem, at location: CGPoint?) {
        if let location, let row = taskRow(at: location), row.taskId == item.id {
            rowDrag = row
            rowCarry.lift(row)
            lifted = nil
            tapsHeldBackUntil = .distantFuture
            return
        }
        rowDrag = nil
        lifted = CalendarLift(itemId: item.id, time: Date(), location: location)
        tapsHeldBackUntil = .distantFuture
        viewModel.gesture(.select(itemId: item.id))
    }

    /// Takes hold of the item a drag over the day carries. An item that lifts here is selected, as a held item is; one
    /// that comes back after it left the day is carried on, as it was taken.
    func carryDragged(_ itemId: String, liftedAt lift: CGPoint? = nil) {
        guard let location = frames.dropLocation, carry?.item.id != itemId,
            let item = state.days.lazy.flatMap(\.items).first(where: { $0.id == itemId }) else { return }
        if let reentry, reentry.itemId == itemId {
            carry = CalendarCarry(
                item: item, start: location, grab: reentry.grab, moved: true,
                isSystemDrag: true, startTop: frames.content.minY
            )
            moveCarry(to: location)
            return
        }
        var taken = takeHold(of: item, at: location, isSystemDrag: true)
        // The finger holds the item where it lifted it, which may lie a little before where the drag reached the day.
        if let lift { taken.grab = grab(of: item, at: lift) }
        carry = taken
        if item.editable, state.selectedItemId != itemId { viewModel.gesture(.select(itemId: itemId)) }
    }

    /// The finger of a drag is at `location`: the carried item follows it.
    func dragMoved(to location: CGPoint) {
        frames.dropLocation = location
        if let rowDrag { rowCarry.carry(rowDrag, at: location) }
        moveCarry(to: location)
    }

    /// The drag left the day, for another part of the screen or another app, or it ended without a drop. A moved item
    /// goes back to its place and is let go of, to be carried on should the drag come back; an item lifted and let go
    /// where it lay stays held, with its menu, as after a long press.
    func dragExited() {
        frames.dropLocation = nil
        rowCarry.stop()
        restEdge(0)
        guard let carry else { return }
        releaseCarry()
        guard carry.moved else { return }
        reentry = CalendarReentry(itemId: carry.item.id, grab: carry.grab)
        viewModel.gesture(.endDrag(commit: false))
        viewModel.gesture(.tapBackground)
    }

    /// The drag was dropped on the day at `location`: the item moves there.
    func dropped(at location: CGPoint) {
        frames.dropLocation = nil
        restEdge(0)
        reentry = nil
        guard let carry else { return }
        guard carry.moved, carry.item.editable else {
            releaseCarry()
            return
        }
        moveCarry(to: location)
        releaseCarry()
        viewModel.gesture(.endDrag(commit: true))
    }

    /// Reads the item a drag from another window carries and moves it to where it was dropped, its top at the finger.
    func dropFromElsewhere(at location: CGPoint, providers: [NSItemProvider]) -> Bool {
        guard let provider = providers.first else { return false }
        _ = provider.loadTransferable(type: CalendarItemTransfer.self) { result in
            guard case .success(let transfer) = result else { return }
            Task { @MainActor in droppedItem = CalendarDroppedItem(id: transfer.id, location: location) }
        }
        return true
    }

    /// Moves an item dropped from another window, once read, to the day and the time under the finger.
    func placeDropped(_ dropped: CalendarDroppedItem) {
        if let row = rowDrag, row.taskId == dropped.id {
            rowDrag = nil
            placeTask(of: row, at: dropped.location)
            return
        }
        guard let item = state.days.lazy.flatMap(\.items).first(where: { $0.id == dropped.id }), item.editable else {
            return
        }
        carry = CalendarCarry(
            item: item, start: dropped.location, grab: 0, moved: true,
            isSystemDrag: true, startTop: frames.content.minY
        )
        frames.carryLocation = dropped.location
        sendMove()
        releaseCarry()
        viewModel.gesture(.endDrag(commit: true))
    }

    /// A task dropped from its event goes where its preview showed it would land.
    func placeTask(of row: CalendarTaskRowFrame, at location: CGPoint) {
        tapsHeldBackUntil = Date().addingTimeInterval(Self.tapHoldBack)
        rowCarry.stop()
        switch rowLanding(of: row, at: location) {
        case nil, .ownEvent:
            return
        case .event(let id):
            viewModel.gesture(.moveToEvent(itemId: row.taskId, eventId: id))
        case .allDay:
            viewModel.gesture(.pullFromEvent(itemId: row.taskId, day: shownDay, rawStart: 0, overAllDayRow: true))
        case .time:
            viewModel.gesture(.pullFromEvent(
                itemId: row.taskId, day: shownDay, rawStart: minutes(at: location.y), overAllDayRow: false
            ))
        }
    }

    /// Where a task carried out of its event would land if let go of at `location`: nowhere over the week; in the
    /// all-day row over the rest of the header, which also covers the events scrolled under it; else into the event
    /// under the finger, or on the timeline at the quarter hour there.
    func rowLanding(of row: CalendarTaskRowFrame, at location: CGPoint) -> CalendarRowLanding? {
        guard location.y >= allDayZoneTop else { return nil }
        if location.y < headerHeight { return .allDay }
        if let over = eventId(at: location, excluding: "") {
            return over == row.eventId ? .ownEvent : .event(id: over)
        }
        return .time(start: CalendarRowDragPreview.snapped(minutes(at: location.y)))
    }

    /// The task a drag carries out of its event, where it would land.
    @ViewBuilder var rowDragPreview: some View {
        if let row = rowDrag {
            CalendarRowDragPreview(
                row: row,
                carry: rowCarry,
                host: dayState(shownDay).items.first { $0.id == row.eventId },
                day: shownDay,
                geometry: CalendarGeometry(hourHeight: CGFloat(hourHeight)),
                timelineTop: { frames.contentTop },
                width: dayWidth,
                landing: { rowLanding(of: row, at: $0) },
                eventFrame: { eventFrames[$0] }
            )
        }
    }

    /// The system's drag of an item ended, wherever it was dropped: one carried back later is a new drag, and one
    /// still carried was let go of where nothing takes it, as over the week, and goes back to its place.
    func dragEnded() {
        reentry = nil
        rowCarry.stop()
        if carry?.isSystemDrag == true { dragExited() }
        reentry = nil
    }
}

/// Something the system's drag did over the day, queued for the view to handle in its current state.
struct CalendarDropEvent: Equatable {

    enum Kind {
        case entered
        case moved
        case exited
        case dropped
        case ended
    }

    let kind: Kind
    let location: CGPoint?
    /// Tells two events of the same kind at the same place apart.
    let event = UUID()
}

/// An item that lifted into a drag, and when.
struct CalendarLift {

    let itemId: String
    let time: Date
    /// Where the finger lifted it, when the drag says.
    let location: CGPoint?
}

/// An item dropped on the day from another window, and where.
struct CalendarDroppedItem: Equatable {

    let id: String
    let location: CGPoint
    /// Tells two drops of the same item at the same place apart, so each is taken.
    let drop = UUID()
}

/// The item a drag carried out of the day, and where the finger held it, for when it comes back.
struct CalendarReentry {

    let itemId: String
    let grab: Int
}

#if os(iOS)
// MARK: - Drag source
extension CalendarDayView {

    /// What the drag source of the day's items asks of the day view.
    var dragSourceModel: CalendarDragSourceModel {
        CalendarDragSourceModel(
            item: { location in
                // A task's row inside an event lifts the task out of the event, not the event.
                if state.drag == nil, let row = taskRow(at: location) { return row.asItem(on: shownDay) }
                guard state.drag == nil, let id = itemId(at: location),
                    let item = dayState(shownDay).items.first(where: { $0.id == id }) ?? heldItemOnDay(id),
                    item.kind == .event || item.kind == .task || item.kind == .trace else { return nil }
                return item
            },
            // A task lifted out of its event lifts from its row there, even when the day also shows it on its own.
            frame: { id in rowDrag?.taskId == id ? rowDrag?.frame : itemFrames[id] ?? rowFrame(of: id) },
            transfer: { CalendarItemTransfer($0, timezone: state.timezone) },
            isOverDay: { location in
                location.y >= allDayZoneTop && location.y <= frames.viewport.maxY && location.x >= 0
                    && location.x <= dayWidth
            },
            lifted: { item, location in noteLift(of: item, at: location) },
            ended: {
                tapsHeldBackUntil = Date().addingTimeInterval(Self.tapHoldBack)
                dropQueue.push(CalendarDropEvent(kind: .ended, location: nil))
            }
        )
    }

    /// An item of the shown day that is drawn in its header rather than among its timed items.
    func heldItemOnDay(_ id: String) -> CalendarItem? {
        allDayItems(shownDay).first { $0.id == id }
    }
}
#endif
