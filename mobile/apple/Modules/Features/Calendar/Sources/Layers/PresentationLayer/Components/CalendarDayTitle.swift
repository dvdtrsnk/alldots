import SwiftUI

/// The title of the shown day with its week number, which rides with the day's page as the system Calendar's does:
/// while the pages move, the title of each day in view moves with its page, clipped to the width of the view.
struct CalendarDayTitle: View {

    // MARK: - Dependencies
    /// The day shown while the pages have not reported where they are.
    let day: String
    let scroll: CalendarDayScroll

    // MARK: - State
    @State private var width: CGFloat = 0

    // MARK: - Body
    var body: some View {
        ZStack {
            // Before the pages report where they are, the shown day's title is in place.
            CalendarPageRide(day: scroll.leading ?? day, scroll: scroll, width: width, placeOutOfView: 0) {
                title(scroll.leading ?? day)
            }
            if let trailing = scroll.trailing, scroll.isMoving {
                CalendarPageRide(day: trailing, scroll: scroll, width: width, placeOutOfView: 1) {
                    title(trailing)
                }
            }
        }
        .frame(maxWidth: .infinity)
        .onGeometryChange(for: CGFloat.self, of: { $0.size.width }, action: { width = $0 })
        .clipped()
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(CalendarDates.dayTitle(shownDay))
        .accessibilityAddTraits(.isHeader)
    }
}

// MARK: - Private
private extension CalendarDayTitle {

    var shownDay: String {
        scroll.visibleDay(resting: day)
    }

    func title(_ day: String) -> some View {
        Text(CalendarDates.dayTitle(day))
            .font(.subheadline.weight(.semibold))
            .lineLimit(1)
            .minimumScaleFactor(0.75)
            .frame(maxWidth: .infinity)
            .overlay(alignment: .leading) { weekNumber(day) }
            .padding(.horizontal, 16)
    }

    /// The week the day is in, quietly at the start of the date line.
    func weekNumber(_ day: String) -> some View {
        let format = String(localized: "calendar.weekNumber", bundle: .module)
        return Text(String(format: format, locale: .current, CalendarDates.isoWeek(day)))
            .font(.subheadline)
            .foregroundStyle(.secondary)
    }
}
