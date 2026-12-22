import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The row over the grids: what they show in large letters, the four views to choose from in the middle, and Today
/// between the arrows at the trailing edge.
struct CalendarTitleBar: View {

    // MARK: - Dependencies
    @ObservedObject var board: CalendarBoard

    // MARK: - Body
    var body: some View {
        // The views stand in the middle while there is room beside them; a narrow window has them in a menu.
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 12) {
                title(titleParts, size: 22).frame(maxWidth: .infinity, alignment: .leading)
                modes.pickerStyle(.segmented)
                turning.frame(maxWidth: .infinity, alignment: .trailing)
            }
            HStack(spacing: 10) {
                title(titleParts, size: 18)
                Spacer(minLength: 0)
                modes.pickerStyle(.segmented)
                turning
            }
            HStack(spacing: 8) {
                title(titleParts, size: 18)
                Spacer(minLength: 0)
                modes.pickerStyle(.menu)
                turning
            }
            HStack(spacing: 6) {
                title((CalendarFormats.shortMonth(board.day), " \(board.day.parts.year)"), size: 16)
                Spacer(minLength: 0)
                modes.pickerStyle(.menu)
                turning
            }
        }
        .padding(.leading, 16)
        .padding(.trailing, 14)
        .frame(height: 46)
    }

    // MARK: - Title
    private func title(_ parts: (strong: String, light: String), size: CGFloat) -> some View {
        (Text(verbatim: parts.strong).fontWeight(.semibold) + Text(verbatim: parts.light))
            .font(.system(size: size))
            .lineLimit(1)
            .fixedSize()
            .accessibilityAddTraits(.isHeader)
            .accessibilityIdentifier(MacCalendarIdentifiers.title)
    }

    /// The month in strong letters with its year; the day in full; the year alone.
    private var titleParts: (strong: String, light: String) {
        let day = board.day
        let year = String(day.parts.year)
        switch board.mode {
        case .day:
            let words = CalendarFormats.fullDay(day)
            guard let range = words.range(of: year, options: .backwards) else { return (words, "") }
            return (String(words[..<range.lowerBound]), String(words[range.lowerBound...]))
        case .week:
            // A week over the end of a month names both.
            let first = day.monday
            let last = first + 6
            guard !first.isSameMonth(as: last) else { return (CalendarFormats.month(first), " " + year) }
            let ofFirst = first.parts.year == last.parts.year ? "" : " \(first.parts.year)"
            let months = CalendarFormats.month(first) + ofFirst + " – " + CalendarFormats.month(last)
            return (months, " \(last.parts.year)")
        case .month: return (CalendarFormats.month(day), " " + year)
        case .year: return (year, "")
        }
    }

    // MARK: - Views
    private var modes: some View {
        Picker(selection: Binding(get: { board.mode }, set: { board.show($0) })) {
            ForEach(CalendarBoard.Mode.allCases, id: \.self) { mode in
                Text(verbatim: mode.words).tag(mode)
            }
        } label: {
            Text("calendar.view", bundle: .module)
        }
        .labelsHidden()
        .fixedSize()
        .accessibilityIdentifier(MacCalendarIdentifiers.modes)
    }

    // MARK: - Turning
    private var turning: some View {
        HStack(spacing: 2) {
            Button { board.page(-1) } label: { Image(systemName: "chevron.left") }
                .buttonStyle(.macIcon)
                .macHelp(Text("calendar.previous", bundle: .module))
                .accessibilityIdentifier(MacCalendarIdentifiers.previous)
            Button { board.goToday() } label: { Text("calendar.today", bundle: .module) }
                .buttonStyle(CalendarChoiceStyle(isChosen: false))
                .help(CalendarFormats.fullDay(board.today))
                .accessibilityIdentifier(MacCalendarIdentifiers.today)
            Button { board.page(1) } label: { Image(systemName: "chevron.right") }
                .buttonStyle(.macIcon)
                .macHelp(Text("calendar.next", bundle: .module))
                .accessibilityIdentifier(MacCalendarIdentifiers.next)
        }
        .fixedSize()
    }
}

// MARK: - Words
extension MacCalendarPlace.Mode {

    var words: String {
        switch self {
        case .day: String(localized: "calendar.mode.day", bundle: .module)
        case .week: String(localized: "calendar.mode.week", bundle: .module)
        case .month: String(localized: "calendar.mode.month", bundle: .module)
        case .year: String(localized: "calendar.mode.year", bundle: .module)
        }
    }
}
