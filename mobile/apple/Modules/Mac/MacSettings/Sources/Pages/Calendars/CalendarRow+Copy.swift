import CoreKit
import Foundation

// MARK: - Opened
extension CalendarRow {

    /// The row `id` of `rows`, or, when it is gone after a calendar was added to `beforeAdding`, the added one: the
    /// device gives a new calendar an id until the server answers with the lasting one.
    static func opened(_ id: String?, in rows: [CalendarRow], beforeAdding: Set<String>?) -> CalendarRow? {
        guard let id else { return nil }
        if let row = rows.first(where: { $0.id == id }) { return row }
        return beforeAdding.flatMap { before in rows.first { $0.group == .own && !before.contains($0.id) } }
    }
}

// MARK: - Failure
extension CalendarListState {

    /// The change that did not go through, until the person dismissed it.
    var failedChange: Failed? { problem ? Failed(kind: problemFailure) : nil }
}

// MARK: - Copy
extension CalendarRow {

    /// What fills a calendar Alldots keeps itself; nil for the others.
    var subtitle: String? {
        switch systemKey {
        case "tasks": String(localized: "calendars.sub.tasks", bundle: .module)
        case "birthdays": String(localized: "calendars.sub.birthdays", bundle: .module)
        case "sleep": String(localized: "calendars.sub.sleep", bundle: .module)
        case "holidaysCz": String(localized: "calendars.sub.holidaysCz", bundle: .module)
        default: nil
        }
    }

    /// The name the provider gives an account's calendar that was renamed here; nil when it was not.
    var providerName: String? {
        guard group == .account, let remoteName, remoteName != name else { return nil }
        return SettingsWords.text("calendars.detail.remoteName", remoteName)
    }

    /// What can be done with the calendar and what its notifications follow.
    var hint: String {
        switch (systemKey, group) {
        case ("tasks", _): String(localized: "calendars.detail.hint.tasks", bundle: .module)
        case ("birthdays", _): String(localized: "calendars.detail.hint.birthdays", bundle: .module)
        case (_, .subscription): String(localized: "calendars.detail.hint.subscription", bundle: .module)
        case (_, .account) where readOnly:
            String(localized: "calendars.detail.hint.accountReadOnly", bundle: .module)
        case (_, .account): String(localized: "calendars.detail.hint.account", bundle: .module)
        default: String(localized: "calendars.detail.hint.default", bundle: .module)
        }
    }
}

// MARK: - Swatch
extension CalendarSwatch {

    var name: String {
        switch key {
        case "red": String(localized: "calendars.color.red", bundle: .module)
        case "orange": String(localized: "calendars.color.orange", bundle: .module)
        case "yellow": String(localized: "calendars.color.yellow", bundle: .module)
        case "green": String(localized: "calendars.color.green", bundle: .module)
        case "teal": String(localized: "calendars.color.teal", bundle: .module)
        case "blue": String(localized: "calendars.color.blue", bundle: .module)
        case "indigo": String(localized: "calendars.color.indigo", bundle: .module)
        case "purple": String(localized: "calendars.color.purple", bundle: .module)
        case "pink": String(localized: "calendars.color.pink", bundle: .module)
        case "brown": String(localized: "calendars.color.brown", bundle: .module)
        case "gray": String(localized: "calendars.color.gray", bundle: .module)
        default: key
        }
    }
}

// MARK: - Impact
extension CalendarImpact {

    /// What deleting the calendar deletes with it and whom it writes to.
    var words: String {
        if eventCount == 0 { return String(localized: "calendars.delete.empty", bundle: .module) }
        if cancellationCount == 0 { return SettingsWords.text("calendars.delete.events", eventCount) }
        return SettingsWords.text(
            "calendars.delete.cancellations", eventCount, recipientCount, cancellationCount
        )
    }
}
