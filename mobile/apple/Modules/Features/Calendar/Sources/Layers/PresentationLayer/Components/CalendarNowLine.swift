import DesignSystem
import SwiftUI

/// The current time in a capsule over the hour labels, and the line from it across the day, in the gold that marks
/// today wherever the app shows dates. It is drawn on the day the device's own clock is on, from that clock, and moves
/// each second, so it never steps by the minute and is where the clock says even the moment the app is on screen
/// again after a while away.
struct CalendarNowLine: View {

    // MARK: - Dependencies
    let day: String
    let geometry: CalendarGeometry

    // MARK: - Body
    var body: some View {
        // A page the clock is not on draws nothing, so its second tick costs next to nothing, and it already ticks
        // when midnight turns the clock to its day.
        TimelineView(.periodic(from: Date(timeIntervalSinceReferenceDate: 0), by: 1)) { _ in
            let now = CalendarDates.deviceTime()
            if now.day == day {
                line(at: now.minutes)
            }
        }
    }

    private func line(at minutes: Double) -> some View {
        HStack(spacing: 0) {
            Text(CalendarDates.clock(minutes: Int(minutes)))
                .font(.caption2.weight(.bold).monospacedDigit())
                .lineLimit(1)
                .minimumScaleFactor(0.6)
                .foregroundStyle(.white)
                .padding(.horizontal, 5)
                .padding(.vertical, 2)
                .background(Capsule().fill(Theme.Colors.today))
                .frame(width: CalendarGeometry.gutter, alignment: .trailing)
            Rectangle().fill(Theme.Colors.today).frame(height: 1)
        }
        .frame(height: 18)
        .offset(y: geometry.y(minutes: minutes) - 9)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}
