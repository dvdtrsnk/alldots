import CoreKit
import SwiftUI

// MARK: - Change of zoom
extension CalendarScreen {

    /// The row of the month grid the selected day is in.
    var rowIndex: Int { (viewModel.state.monthGrid.firstIndex(of: viewModel.state.selectedDay) ?? 0) / 7 }

    /// How far the selected day's row lies from the row last measured.
    var rowMove: CGFloat {
        CGFloat(rowIndex - zoomMeasures.monthRowIndex) * (zoomMeasures.monthRow?.height ?? 0)
    }

    /// Where the selected day's number lies in a month that was not shown yet: below the header, in its week's row,
    /// at the top of the cell, with the selected month scrolled to the top as a month view first shows it.
    var estimatedMonthDay: CGRect? {
        guard let header = zoomMeasures.monthHeaderHeight, zoomSpaceSize.height > header else { return nil }
        let rowHeight = CalendarMonthZoom.storedHeight()
        let top = header + CGFloat(rowIndex) * rowHeight + CalendarMonthCell.digitTop
        return CGRect(x: 0, y: top, width: CalendarMonthCell.digitSize, height: CalendarMonthCell.digitSize)
    }

    /// A change whose view is mounted and waits to be laid out.
    struct PendingReveal {

        let zoom: CalendarZoom
        let change: CalendarZoomTransition
    }

    /// Mounts the view of `new` hidden, so it is laid out while the one on screen still stands, and reveals it in the
    /// animation of the change once it has been (at once when it was still mounted).
    func beginZoomChange(from old: CalendarZoom, to new: CalendarZoom) {
        guard !stage.isEmpty else {
            stage.start(at: new)
            return
        }
        let day = viewModel.state.selectedDay
        let change = CalendarZoomTransition(
            source: old,
            target: new,
            month: CalendarDates.month(day),
            monthFrame: zoomMeasures.monthFrames[CalendarDates.month(day)],
            space: zoomSpaceSize,
            stripDay: zoomMeasures.stripDay,
            monthDay: zoomMeasures.monthDay?.offsetBy(dx: 0, dy: rowMove) ?? estimatedMonthDay
        )
        warmUp?.cancel()
        parking?.cancel()
        pending = nil
        switch stage.mount(new, hidden: change.effect(for: new)) {
        case .ready:
            reveal(new, in: change)
        case .needsLook:
            // The look it comes in with is set in this pass; the animation starts in the next one.
            warmUp = Task {
                await Task.yield()
                guard !Task.isCancelled else { return }
                reveal(new, in: change)
            }
        case .needsWarmUp:
            pending = PendingReveal(zoom: new, change: change)
            warmUp = Task {
                try? await Task.sleep(for: CalendarZoomTransition.warmUp)
                guard !Task.isCancelled else { return }
                revealPending()
            }
        }
    }

    /// Mounts the views of the zooms that are not mounted, one after another and unseen, once the calendar has been
    /// still for a moment, so a change brings in a view that is already laid out.
    func scheduleParking() {
        parking?.cancel()
        parking = Task {
            for zoom in stage.unmounted {
                try? await Task.sleep(for: .milliseconds(450))
                guard !Task.isCancelled else { return }
                stage.park(zoom)
            }
        }
    }

    func revealPending() {
        guard let reveal = pending else { return }
        pending = nil
        warmUp?.cancel()
        self.reveal(reveal.zoom, in: reveal.change)
    }

    /// Shows the view of `zoom` and sends the others out, in the animation of the change; another view starts at its
    /// own place, with the haze at the top.
    func reveal(_ zoom: CalendarZoom, in change: CalendarZoomTransition) {
        let generation = stage.generation + 1
        #if os(iOS)
        animator.animate(
            change,
            geometry: CalendarZoomGeometry(
                monthRow: zoomMeasures.monthRow?.offsetBy(dx: 0, dy: rowMove),
                dayHeader: zoomMeasures.dayHeader,
                dayStrip: zoomMeasures.dayStrip,
                dayDigits: zoomMeasures.stripDay,
                monthTitle: zoomMeasures.monthTitle,
                monthLetters: zoomMeasures.monthLetters,
                space: zoomSpaceSize
            ),
            commit: {
                var transaction = Transaction()
                transaction.disablesAnimations = true
                withTransaction(transaction) { stage.reveal(zoom) { change.effect(for: $0) } }
            },
            completion: {
                stage.finish(generation)
                scheduleParking()
            }
        )
        withAnimation(CalendarZoomTransition.animation) { paperScroll.offset = 0 }
        #else
        withAnimation(CalendarZoomTransition.animation) {
            isBeaconMoved.toggle()
            stage.reveal(zoom) { change.effect(for: $0) }
            paperScroll.offset = 0
        } completion: {
            stage.finish(generation)
            scheduleParking()
        }
        #endif
    }
}
