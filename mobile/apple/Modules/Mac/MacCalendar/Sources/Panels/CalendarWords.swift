import CoreKit
import Foundation

// MARK: - Calendar
extension CalendarRow {

    /// What fills a calendar Alldots keeps itself.
    var subtitleWords: String? {
        switch systemKey {
        case "tasks": String(localized: "calendars.sub.tasks", bundle: .module)
        case "birthdays": String(localized: "calendars.sub.birthdays", bundle: .module)
        case "sleep": String(localized: "calendars.sub.sleep", bundle: .module)
        case "holidaysCz": String(localized: "calendars.sub.holidaysCz", bundle: .module)
        default: nil
        }
    }

    /// The provider's own name of a calendar that was renamed here.
    var providerWords: String? {
        guard group == .account, let remoteName, remoteName != name else { return nil }
        return CalendarItem.words("calendars.detail.remoteName", remoteName)
    }

    /// What the notifications of the calendar and its settings mean.
    var hintWords: String {
        switch (systemKey, group) {
        case ("tasks", _): String(localized: "calendars.detail.hint.tasks", bundle: .module)
        case ("birthdays", _): String(localized: "calendars.detail.hint.birthdays", bundle: .module)
        case (_, .subscription): String(localized: "calendars.detail.hint.subscription", bundle: .module)
        case (_, .account) where readOnly: String(localized: "calendars.detail.hint.accountReadOnly", bundle: .module)
        case (_, .account): String(localized: "calendars.detail.hint.account", bundle: .module)
        case (_, .space): String(localized: "calendars.detail.hint.space", bundle: .module)
        case (_, .own), (_, .system): String(localized: "calendars.detail.hint.default", bundle: .module)
        }
    }
}

// MARK: - Colour
extension CalendarSwatch {

    /// `Red`; a colour without a name shows its value.
    var words: String {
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
        default: hex
        }
    }
}

// MARK: - Deleting
extension CalendarImpact {

    /// What deleting the calendar takes with it.
    var words: String {
        if eventCount == 0 { return String(localized: "calendars.delete.empty", bundle: .module) }
        guard cancellationCount > 0 else {
            let format = String(localized: "calendars.delete.events", bundle: .module)
            return String(format: format, locale: .current, eventCount)
        }
        let format = String(localized: "calendars.delete.cancellations", bundle: .module)
        return String(format: format, locale: .current, eventCount, recipientCount, cancellationCount)
    }
}

// MARK: - Sync
extension InternetServiceStatus {

    /// How the sync of an account's calendars is doing; nothing while it is well.
    var calendarWords: String? {
        switch self {
        case .ok: nil
        case .off: String(localized: "calendars.account.status.off", bundle: .module)
        case .pending: String(localized: "calendars.account.status.pending", bundle: .module)
        case .syncing: String(localized: "calendars.account.status.syncing", bundle: .module)
        case .error: String(localized: "calendars.account.status.error", bundle: .module)
        case .needsReauthorization: String(localized: "calendars.account.status.reauth", bundle: .module)
        case .needsConsent: String(localized: "calendars.account.status.consent", bundle: .module)
        }
    }

    var needsCalendarAttention: Bool {
        switch self {
        case .error, .needsReauthorization, .needsConsent: true
        case .off, .pending, .syncing, .ok: false
        }
    }
}
