import CoreKit
import DesignSystem
import SwiftUI

// MARK: - Calendar lock
extension ItemDetailsScreen {

    /// The day and times of an event whose calendar decides, as text without chevrons and pickers, with how it repeats.
    @ViewBuilder var lockedRows: some View {
        lockedRow("details.date", symbol: "calendar", tint: .red, value: LockedValues.day(state.date))
            .accessibilityIdentifier(TasksIdentifiers.detailsDate)
        if !state.allDay {
            lockedRow("details.start", symbol: "clock", tint: .blue, value: LockedValues.time(state.timeFrom))
            lockedRow(
                "details.end",
                symbol: "clock.badge.checkmark",
                tint: .indigo,
                value: LockedValues.time(state.timeTo),
                detail: lastsText
            )
        } else {
            LabeledContent {
                Image(systemName: "checkmark").accessibilityHidden(true)
            } label: {
                rowLabel("details.allDay", symbol: "sun.max", tint: .orange)
            }
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isSelected)
        }
        if let rule = state.repeatRule {
            lockedRow("details.repeat", symbol: "repeat", tint: .gray, value: RepeatRuleFormatting.title(rule))
                .accessibilityIdentifier(TasksIdentifiers.detailsRepeat)
            if let end = state.seriesEnd {
                lockedRow(
                    "details.repeatEnd",
                    symbol: "calendar.badge.checkmark",
                    tint: .gray,
                    value: LockedValues.day(end)
                )
                .accessibilityIdentifier(TasksIdentifiers.detailsRepeatEnd)
            }
        }
    }

    private func lockedRow(
        _ title: LocalizedStringKey,
        symbol: String,
        tint: Color,
        value: String,
        detail: String? = nil
    ) -> some View {
        LabeledContent {
            Text(verbatim: value)
        } label: {
            rowLabel(title, symbol: symbol, tint: tint, detail: detail)
        }
    }
}

/// How a day and a time of a locked event read.
enum LockedValues {

    static func day(_ day: String?) -> String {
        day.flatMap(IsoDay.date(from:))?.formatted(date: .abbreviated, time: .omitted) ?? ""
    }

    /// `24:00`, the end of a day, reads as midnight, as in the pickers.
    static func time(_ time: String?) -> String {
        guard let time, let date = ClockTime.date(from: time == "24:00" ? "00:00" : time) else { return "" }
        return date.formatted(date: .omitted, time: .shortened)
    }
}

// MARK: - Lock reasons
extension EventLock {

    /// The one line under the time that says why the time and the guests are fixed.
    var text: String {
        switch self {
        case .organizedByOthers: String(localized: "details.lock.organizedByOthers", bundle: .module)
        case .readOnlyCalendar: String(localized: "details.lock.readOnlyCalendar", bundle: .module)
        case .guestsInvited: String(localized: "details.lock.guestsInvited", bundle: .module)
        }
    }
}
