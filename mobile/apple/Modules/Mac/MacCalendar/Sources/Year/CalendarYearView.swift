import AppKit
import CoreKit
import MacKit
import SwiftUI

/// The twelve months of a year, the days shaded by how much is on them. A click shows what is on a day, a second one
/// goes there; a month's name goes to the month, and two fingers across turn the year.
struct CalendarYearView: View {

    // MARK: - Dependencies
    @ObservedObject var board: CalendarBoard

    // MARK: - Body
    var body: some View {
        GeometryReader { proxy in
            let columns = proxy.size.width > 760 ? 4 : 3
            let rows = 12 / columns
            let height = max((proxy.size.height - 32) / CGFloat(rows) - 18, 150)
            ScrollView {
                LazyVGrid(
                    columns: Array(repeating: GridItem(.flexible(), spacing: 34), count: columns), spacing: 18
                ) {
                    ForEach(1...12, id: \.self) { number in
                        month(CalDay(year: board.day.parts.year, month: number, day: 1), height: height)
                    }
                }
                .padding(.horizontal, 28)
                .padding(.vertical, 12)
            }
            .scrollBounceBehavior(.basedOnSize)
        }
        .id(board.day.parts.year)
        .transition(.opacity)
        .animation(MacMetrics.animation, value: board.day.parts.year)
        .background { CalendarSwipeReader { board.page($0) } }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacCalendarIdentifiers.year)
    }

    private func month(_ month: CalDay, height: CGFloat) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Button { board.show(.month, day: month) } label: {
                Text(verbatim: CalendarFormats.month(month))
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(
                        month.isSameMonth(as: board.today) ? Color(nsColor: CalendarPalette.today) : .primary
                    )
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .padding(.leading, 6)
            .accessibilityIdentifier(MacCalendarIdentifiers.yearMonth(month.parts.month))
            CalendarMonthGrid(
                month: month, today: board.today, selected: board.day,
                numberSize: min(max(height / 14, 10.5), 14), marks: count, showsOthers: false
            ) { day, clicks in
                if clicks == 2 {
                    board.show(.day, day: day)
                } else {
                    board.listInYear(day)
                }
            }
            .frame(height: height - 22)
            .overlay(alignment: .topLeading) { anchor(in: month, height: height - 22) }
        }
    }

    /// What the popover of the listed day stands beside: the cell of the day.
    @ViewBuilder
    private func anchor(in month: CalDay, height: CGFloat) -> some View {
        if let listed = board.listedDay, listed.isSameMonth(as: month) {
            GeometryReader { proxy in
                let index = listed - month.monday
                let cell = CGSize(width: proxy.size.width / 7, height: height / 7)
                Color.clear
                    .frame(width: cell.width, height: cell.height)
                    .macPopover(
                        isPresented: Binding(
                            get: { board.listedDay != nil }, set: { if !$0 { board.listedDay = nil } }
                        ),
                        edge: .trailing, width: 280
                    ) {
                        CalendarDayList(day: listed, board: board)
                    }
                    .padding(.leading, CGFloat(index % 7) * cell.width)
                    .padding(.top, CGFloat(index / 7 + 1) * cell.height)
            }
            .allowsHitTesting(false)
        }
    }

    /// The events of the day; tasks and habits, which every day has, would shade them all alike.
    private func count(_ day: CalDay) -> Int { board.days[day]?.items.count { $0.kind == .event } ?? 0 }
}

/// Tells of one step for each movement of two fingers across its part of the window.
struct CalendarSwipeReader: NSViewRepresentable {

    let turn: @MainActor (Int) -> Void

    func makeNSView(context: Context) -> ReaderView { ReaderView() }

    func updateNSView(_ view: ReaderView, context: Context) { view.turn = turn }

    final class ReaderView: NSView {

        var turn: (@MainActor (Int) -> Void)?
        private var monitor: Any?
        private var travel: CGFloat = 0
        private var hasTurned = false

        override func hitTest(_ point: NSPoint) -> NSView? { nil }

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            monitor.map(NSEvent.removeMonitor)
            monitor = nil
            guard window != nil else { return }
            monitor = NSEvent.addLocalMonitorForEvents(matching: .scrollWheel) { [weak self] event in
                MainActor.assumeIsolated { self?.follow(event) }
                return event
            }
        }

        isolated deinit { monitor.map(NSEvent.removeMonitor) }

        private func follow(_ event: NSEvent) {
            guard event.window === window, !isHiddenOrHasHiddenAncestor,
                bounds.contains(convert(event.locationInWindow, from: nil))
            else { return }
            if event.phase.contains(.began) {
                travel = 0
                hasTurned = false
            }
            guard event.momentumPhase.isEmpty, !hasTurned else { return }
            if abs(event.scrollingDeltaX) > abs(event.scrollingDeltaY) { travel += event.scrollingDeltaX }
            guard abs(travel) > 45 else { return }
            hasTurned = true
            turn?(travel < 0 ? 1 : -1)
        }
    }
}
