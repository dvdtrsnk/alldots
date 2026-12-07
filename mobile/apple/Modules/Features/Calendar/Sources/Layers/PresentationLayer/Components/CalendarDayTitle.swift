import SwiftUI

/// The title of the shown day with its week number, which rides with the day's page as the system Calendar's does:
/// while the pages move, the title of each day in view moves with its page, clipped to the width of the view. Only
/// this view reads where the pages are, so a frame of their move redraws the title and nothing else of the day view.
struct CalendarDayTitle: View {

    // MARK: - Dependencies
    /// The day shown while the pages have not reported where they are.
    let day: String
    let scroll: Scroll

    // MARK: - State
    @State private var width: CGFloat = 0

    // MARK: - Body
    var body: some View {
        ZStack {
            title(scroll.leading ?? day)
                .offset(x: -scroll.progress * width)
            if let trailing = scroll.trailing, scroll.progress > 0 {
                title(trailing)
                    .offset(x: (1 - scroll.progress) * width)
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

// MARK: - Scroll
extension CalendarDayTitle {

    /// Where the day pages are: the days of the two pages in view and how far the second has come in, as a share of
    /// the width.
    @Observable
    @MainActor
    final class Scroll {
        var leading: String?
        var trailing: String?
        var progress: CGFloat = 0

        func update(leading: String, trailing: String, progress: CGFloat) {
            self.leading = leading
            self.trailing = trailing
            self.progress = progress
        }
    }
}

// MARK: - Private
private extension CalendarDayTitle {

    /// The day most of whose page is in view.
    var shownDay: String {
        (scroll.progress > 0.5 ? scroll.trailing : scroll.leading) ?? day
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
