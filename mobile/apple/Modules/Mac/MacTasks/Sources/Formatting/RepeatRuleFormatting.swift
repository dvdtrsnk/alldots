import CoreKit
import Foundation

/// How a composed repeat rule reads: `Every 2 weeks (Mon, Fri)`, `Monthly (15th, last day)`,
/// `Yearly (fourth Thursday of November)`, then `skip weekends`, the end (`until 31 Dec 2027`, `5 times`) and
/// `after completion`. The words follow the locale.
enum RepeatRuleFormatting {

    /// The label of a task's repeat: a preset's own words with the day it keeps (`Every week (Saturday)`), or the
    /// rule's when it was composed.
    static func title(
        _ repeats: TaskRepeat,
        rule: RepeatRule?,
        calendar: Calendar = .current,
        locale: Locale = .current
    ) -> String {
        let preset = WorkFormatting.repeatTitle(repeats)
        guard let rule else { return preset }
        switch repeats {
        case .custom:
            return title(rule, calendar: calendar, locale: locale)
        case .weekly where rule.frequency == .weekly, .monthly where rule.frequency == .monthly,
             .yearly where rule.frequency == .yearly:
            guard let day = presetDay(rule, calendar: calendar, locale: locale) else { return preset }
            return "\(preset) (\(day))"
        case .never, .daily, .weekdays, .weekly, .monthly, .yearly:
            return preset
        }
    }

    /// A preset as it would repeat from the task's day: `Every week (Saturday)`, `Every month (5th)`.
    static func presetTitle(_ option: TaskRepeat, on day: String?, locale: Locale = .current) -> String {
        let title = WorkFormatting.repeatTitle(option)
        guard let day, let date = IsoDay.date(from: day) else { return title }
        let calendar = IsoDay.calendar
        let detail: String? = switch option {
        case .weekly:
            weekdayName(
                (calendar.component(.weekday, from: date) + 5) % 7 + 1, short: false, calendar: calendar, locale: locale
            )
        case .monthly: monthDayName(calendar.component(.day, from: date), locale: locale)
        case .yearly: date.formatted(Date.FormatStyle(locale: locale, calendar: calendar).day().month(.wide))
        case .never, .daily, .weekdays, .custom: nil
        }
        return detail.map { "\(title) (\($0))" } ?? title
    }

    static func title(_ rule: RepeatRule, calendar: Calendar = .current, locale: Locale = .current) -> String {
        var text = base(rule)
        if let detail = detail(rule, calendar: calendar, locale: locale), !detail.isEmpty { text += " (\(detail))" }
        if rule.afterCompletion, rule.frequency != .dates {
            let format = String(localized: "repeat.rule.afterCompletion %@", bundle: .module)
            text = String(format: format, locale: locale, text)
        }
        var parts = [text]
        if rule.skipWeekends { parts.append(String(localized: "repeat.rule.skipWeekends", bundle: .module)) }
        if let until = rule.until, let date = WorkFormatting.date(until, calendar: calendar) {
            let day = date.formatted(.dateTime.day().month(.abbreviated).year().locale(locale))
            let format = String(localized: "repeat.rule.until %@", bundle: .module)
            parts.append(String(format: format, locale: locale, day))
        }
        if let count = rule.count { parts.append(String(localized: "repeat.rule.count \(count)", bundle: .module)) }
        return parts.joined(separator: ", ")
    }

    /// How often alone, without days or an end: `Weekly`, `Every 2 weeks`.
    static func base(_ rule: RepeatRule) -> String {
        switch rule.frequency {
        case .daily: String(localized: "repeat.rule.days \(rule.interval)", bundle: .module)
        case .weekly: String(localized: "repeat.rule.weeks \(rule.interval)", bundle: .module)
        case .monthly: String(localized: "repeat.rule.months \(rule.interval)", bundle: .module)
        case .yearly: String(localized: "repeat.rule.years \(rule.interval)", bundle: .module)
        // Before a date is picked the editor names the kind of rule, not "0 specific dates".
        case .dates where rule.dates.isEmpty: String(localized: "repeat.editor.frequency.dates", bundle: .module)
        case .dates: String(localized: "repeat.rule.dates \(rule.dates.count)", bundle: .module)
        }
    }

    /// The interval stepper's words: `Every week` for one, `Every 2 weeks` for more.
    static func interval(_ rule: RepeatRule) -> String {
        guard rule.interval == 1 else { return base(rule) }
        switch rule.frequency {
        case .daily: return WorkFormatting.repeatTitle(.daily)
        case .weekly: return WorkFormatting.repeatTitle(.weekly)
        case .monthly: return WorkFormatting.repeatTitle(.monthly)
        case .yearly: return WorkFormatting.repeatTitle(.yearly)
        case .dates: return base(rule)
        }
    }

    // MARK: - Private
    /// The day a weekly, monthly or yearly preset keeps, in the words its picker shows; nil for any other rule.
    private static func presetDay(_ rule: RepeatRule, calendar: Calendar, locale: Locale) -> String? {
        switch rule.frequency {
        case .weekly where !rule.weekdays.isEmpty:
            rule.weekdays.sorted().map { weekdayName($0, short: false, calendar: calendar, locale: locale) }
                .joined(separator: ", ")
        case .monthly where rule.monthPattern == .days && !rule.monthDays.isEmpty:
            rule.monthDays.sorted().map { monthDayName($0, locale: locale) }.joined(separator: ", ")
        case .yearly where rule.ordinal == nil:
            yearDetail(rule, calendar: calendar, locale: locale)
        case .daily, .weekly, .monthly, .yearly, .dates:
            nil
        }
    }

    private static func detail(_ rule: RepeatRule, calendar: Calendar, locale: Locale) -> String? {
        if rule.afterCompletion { return nil }
        switch rule.frequency {
        case .daily, .dates:
            return nil
        case .weekly:
            return rule.weekdays.sorted().map { weekdayName($0, short: true, calendar: calendar, locale: locale) }
                .joined(separator: ", ")
        case .monthly:
            return monthDetail(rule, calendar: calendar, locale: locale)
        case .yearly:
            return yearDetail(rule, calendar: calendar, locale: locale)
        }
    }

    private static func monthDetail(_ rule: RepeatRule, calendar: Calendar, locale: Locale) -> String {
        switch rule.monthPattern {
        case .days:
            if rule.monthDays.isEmpty { return "" }
            let days = rule.monthDays.sorted { ($0 == -1 ? Int.max : $0) < ($1 == -1 ? Int.max : $1) }
                .map { monthDayName($0, locale: locale) }
                .joined(separator: ", ")
            return String(format: String(localized: "repeat.rule.monthDays %@", bundle: .module), locale: locale, days)
        case .weekday:
            return nthWeekday(rule, calendar: calendar, locale: locale)
        case .workday:
            return rule.ordinal == -1
                ? String(localized: "repeat.rule.workday.last", bundle: .module)
                : String(localized: "repeat.rule.workday.first", bundle: .module)
        }
    }

    private static func yearDetail(_ rule: RepeatRule, calendar: Calendar, locale: Locale) -> String {
        let month = rule.month ?? 1
        if rule.ordinal != nil {
            return String(
                format: yearWeekdayFormat(month),
                locale: locale,
                nthWeekday(rule, calendar: calendar, locale: locale)
            )
        }
        let date = calendar.date(from: DateComponents(year: 2000, month: month, day: rule.day ?? 1)) ?? Date()
        return date.formatted(.dateTime.day().month(.wide).locale(locale))
    }

    /// `last Friday`, `2. středa`.
    static func nthWeekday(_ rule: RepeatRule, calendar: Calendar, locale: Locale) -> String {
        String(
            format: String(localized: "repeat.rule.nthWeekday %@ %@", bundle: .module),
            locale: locale,
            ordinalName(rule.ordinal ?? 1),
            weekdayName(rule.weekday ?? 1, short: false, calendar: calendar, locale: locale)
        )
    }

    static func ordinalName(_ ordinal: Int) -> String {
        switch ordinal {
        case -1: String(localized: "repeat.rule.ordinal.last", bundle: .module)
        case 2: String(localized: "repeat.rule.ordinal.second", bundle: .module)
        case 3: String(localized: "repeat.rule.ordinal.third", bundle: .module)
        case 4: String(localized: "repeat.rule.ordinal.fourth", bundle: .module)
        case 5: String(localized: "repeat.rule.ordinal.fifth", bundle: .module)
        default: String(localized: "repeat.rule.ordinal.first", bundle: .module)
        }
    }

    /// The name of an ISO weekday, 1 (Monday) to 7 (Sunday), in the locale.
    static func weekdayName(_ weekday: Int, short: Bool, calendar: Calendar, locale: Locale) -> String {
        var calendar = calendar
        calendar.locale = locale
        let symbols = short ? calendar.shortStandaloneWeekdaySymbols : calendar.standaloneWeekdaySymbols
        // Calendar symbols start on Sunday.
        let name = symbols[weekday % 7]
        return locale.language.languageCode == .english ? name : name.lowercased(with: locale)
    }

    static func monthName(_ month: Int, calendar: Calendar, locale: Locale) -> String {
        var calendar = calendar
        calendar.locale = locale
        let name = calendar.standaloneMonthSymbols[(month - 1 + 12) % 12]
        return locale.language.languageCode == .english ? name : name.lowercased(with: locale)
    }

    /// The n-th weekday in a month of the year: `%@ of November`, `%@ v listopadu`. One phrase per month, because
    /// Czech names the month after `v` in the locative (`v lednu`, `v prosinci`), which no system format provides.
    private static func yearWeekdayFormat(_ month: Int) -> String {
        switch month {
        case 2: String(localized: "repeat.rule.yearWeekday.2 %@", bundle: .module)
        case 3: String(localized: "repeat.rule.yearWeekday.3 %@", bundle: .module)
        case 4: String(localized: "repeat.rule.yearWeekday.4 %@", bundle: .module)
        case 5: String(localized: "repeat.rule.yearWeekday.5 %@", bundle: .module)
        case 6: String(localized: "repeat.rule.yearWeekday.6 %@", bundle: .module)
        case 7: String(localized: "repeat.rule.yearWeekday.7 %@", bundle: .module)
        case 8: String(localized: "repeat.rule.yearWeekday.8 %@", bundle: .module)
        case 9: String(localized: "repeat.rule.yearWeekday.9 %@", bundle: .module)
        case 10: String(localized: "repeat.rule.yearWeekday.10 %@", bundle: .module)
        case 11: String(localized: "repeat.rule.yearWeekday.11 %@", bundle: .module)
        case 12: String(localized: "repeat.rule.yearWeekday.12 %@", bundle: .module)
        default: String(localized: "repeat.rule.yearWeekday.1 %@", bundle: .module)
        }
    }

    /// `15th` or `15.`, and the last day of the month in words.
    static func monthDayName(_ day: Int, locale: Locale) -> String {
        if day == -1 { return String(localized: "repeat.rule.lastDay", bundle: .module) }
        let formatter = NumberFormatter()
        formatter.locale = locale
        formatter.numberStyle = .ordinal
        return formatter.string(from: NSNumber(value: day)) ?? "\(day)"
    }
}
