import Foundation
import SwiftUI

/// The words and symbols the mail screens derive from stored values: times, initials, avatar colors, file sizes.
enum MailFormatting {

    // MARK: - Times
    /// The moment an ISO timestamp names, or nil for text that is not one. The server writes microseconds, which the
    /// system parser does not take, so the fraction is dropped: the list shows minutes.
    static func date(_ iso: String?) -> Date? {
        guard let iso else { return nil }
        let whole = iso.replacing(/\.\d+/, with: "")
        return try? Date(whole, strategy: .iso8601)
    }

    /// The time a row of the list shows: the clock time today, then "yesterday", the weekday within the last week and
    /// the day and month before that.
    static func listTime(
        _ iso: String?,
        now: Date = .now,
        calendar: Calendar = .current,
        locale: Locale = .current
    ) -> String {
        guard let date = date(iso) else { return "" }
        let style = style(locale, calendar)
        if calendar.isDate(date, inSameDayAs: now) {
            return date.formatted(style.hour().minute())
        }
        if isDayBefore(date, now, calendar) {
            return String(localized: "mail.time.yesterday", bundle: .module, locale: locale)
        }
        let start = calendar.startOfDay(for: date)
        let days = calendar.dateComponents([.day], from: start, to: calendar.startOfDay(for: now)).day ?? 0
        if days < 7 {
            return date.formatted(style.weekday(.abbreviated))
        }
        return date.formatted(style.day().month(.defaultDigits))
    }

    /// The whole moment of a row or a message, for its tooltip.
    static func fullTime(_ iso: String?, calendar: Calendar = .current, locale: Locale = .current) -> String {
        guard let date = date(iso) else { return "" }
        return date.formatted(style(locale, calendar).weekday(.wide).day().month(.wide).year().hour().minute())
    }

    /// The date of a message in an open thread: the day and month, with the clock time.
    static func messageTime(
        _ iso: String?,
        calendar: Calendar = .current,
        locale: Locale = .current
    ) -> String {
        guard let date = date(iso) else { return "" }
        return date.formatted(style(locale, calendar).day().month(.defaultDigits).hour().minute())
    }

    /// The weekday, day and month of a `yyyy-MM-dd` day, read and written in the calendar's own time zone so the day
    /// never moves; nil for text that is not a day.
    static func dueDay(
        _ iso: String?,
        calendar: Calendar = .current,
        locale: Locale = .current
    ) -> String? {
        guard let iso else { return nil }
        let parts = iso.split(separator: "-", omittingEmptySubsequences: false).map { Int($0) }
        guard parts.count == 3, let year = parts[0], let month = parts[1], let day = parts[2],
            let date = calendar.date(from: DateComponents(year: year, month: month, day: day))
        else { return nil }
        return date.formatted(style(locale, calendar).weekday(.abbreviated).day().month())
    }

    // MARK: - People
    /// Up to two capital letters: the first letters of the first and last word of the name, or the first letter of the
    /// address when the name is empty.
    static func initials(name: String, address: String) -> String {
        let words = name.split(whereSeparator: \.isWhitespace)
        let letters = [words.first, words.count > 1 ? words.last : nil].compactMap { $0?.first }
        if !letters.isEmpty { return String(letters).uppercased() }
        return address.first.map { String($0).uppercased() } ?? "\u{2022}"
    }

    /// A color of the avatar that stays the same for the same sender, from a fixed palette.
    static func avatarColor(_ seed: String) -> Color {
        let palette: [Color] = [.teal, .indigo, .pink, .green, .purple, .orange, .blue, .brown]
        let hash = seed.lowercased().unicodeScalars.reduce(UInt32(5381)) { ($0 &* 33) &+ $1.value }
        return palette[Int(hash % UInt32(palette.count))]
    }

    /// The name of the relationship stored under `key`, or the key itself for one the person added.
    static func relationship(_ key: String) -> String {
        switch key {
        case "client": mailText("mail.relationship.client")
        case "closeFriend": mailText("mail.relationship.closeFriend")
        case "parent": mailText("mail.relationship.parent")
        case "girlfriend": mailText("mail.relationship.girlfriend")
        case "therapist": mailText("mail.relationship.therapist")
        case "neighbor": mailText("mail.relationship.neighbor")
        case "colleague": mailText("mail.relationship.colleague")
        case "craftsman": mailText("mail.relationship.craftsman")
        case "doctor": mailText("mail.relationship.doctor")
        default: key
        }
    }

    /// The sender's relationship and the project (or the company) of a thread, as one tag; nil when there is none. A
    /// thread of a subproject names the project in its own chip, so the tag leaves the project out and keeps the
    /// company.
    static func personTag(
        relationship: String?,
        project: String?,
        company: String?,
        fromSubproject: Bool
    ) -> String? {
        let place = fromSubproject ? company : project ?? company
        let parts = [relationship, place].compactMap(\.self)
        return parts.isEmpty ? nil : parts.joined(separator: " \u{00B7} ")
    }

    // MARK: - Files
    /// The capital letters after the last dot of the name, or a bullet when there is none.
    static func fileExtension(_ filename: String) -> String {
        guard let dot = filename.lastIndex(of: "."), dot != filename.startIndex else { return "\u{2022}" }
        let ext = filename[filename.index(after: dot)...].prefix(4).uppercased()
        return ext.isEmpty ? "\u{2022}" : ext
    }

    static func fileSize(_ bytes: Int64) -> String {
        bytes.formatted(.byteCount(style: .file))
    }

    // MARK: - Folders
    /// The SF Symbol of a folder by its stored special purpose; a folder without one is a label.
    static func folderSymbol(_ specialPurpose: String) -> String {
        switch specialPurpose {
        case "inbox": "tray"
        case "sent": "paperplane"
        case "drafts": "doc"
        case "archive": "archivebox"
        case "junk": "exclamationmark.triangle"
        case "trash": "trash"
        default: "tag"
        }
    }
}

// MARK: - Private
private extension MailFormatting {

    /// A format style of `calendar`, in its own time zone, so that a time reads the same wherever the app runs.
    static func style(_ locale: Locale, _ calendar: Calendar) -> Date.FormatStyle {
        Date.FormatStyle(locale: locale, calendar: calendar, timeZone: calendar.timeZone)
    }

    /// Whether `date` falls on the day before `now`.
    static func isDayBefore(_ date: Date, _ now: Date, _ calendar: Calendar) -> Bool {
        guard let yesterday = calendar.date(byAdding: .day, value: -1, to: now) else { return false }
        return calendar.isDate(date, inSameDayAs: yesterday)
    }
}
