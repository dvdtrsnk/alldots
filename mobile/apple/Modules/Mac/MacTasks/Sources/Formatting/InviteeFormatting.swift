import CoreKit
import Foundation

/// How the invitee picker writes its rows, and the text of the message that invites someone without an e-mail
/// address through Messages.
enum InviteeFormatting {

    /// The first line of a row: the person's name, else the address, else the number.
    static func title(_ row: InviteeRow) -> String {
        if let name = row.name?.trimmingCharacters(in: .whitespaces), !name.isEmpty { return name }
        return row.address ?? row.phone ?? ""
    }

    /// The second line of a row: the address of a person, "New address" for a typed one, and for a row without an
    /// address its number, else "No e-mail address".
    static func subtitle(_ row: InviteeRow) -> String {
        switch row.kind {
        case .personAddress:
            return row.address ?? ""
        case .newAddress:
            return String(localized: "invitees.newAddress", bundle: .module)
        case .message:
            let noAddress = String(localized: "invitees.noAddress", bundle: .module)
            guard let phone = row.phone, row.name != nil else { return noAddress }
            return phone + " · " + noAddress
        }
    }

    /// A stable identity of a row in the list.
    static func rowId(_ row: InviteeRow) -> String {
        [row.address ?? "", row.phone ?? "", row.personId ?? ""].joined(separator: "|")
    }

    /// The message that invites to the event: `Invitation: <title>`, then its day (written in full, as the reader
    /// reads it on another day) and time, then its place, each line only when the event has it.
    static func message(
        for state: ItemDetailsState,
        calendar: Calendar = .current,
        locale: Locale = .current
    ) -> String {
        let intro = String(localized: "invitees.message", bundle: .module)
        var lines = [String(format: intro, locale: locale, state.title)]
        if let date = state.date {
            let day = WorkFormatting.date(date, calendar: calendar).map {
                $0.formatted(.dateTime.weekday(.wide).day().month(.wide).year().locale(locale))
            } ?? date
            let time = state.allDay ? nil : WorkFormatting.timeRange(from: state.timeFrom, to: state.timeTo)
            lines.append([day, time].compactMap { $0 }.joined(separator: ", "))
        }
        let place = state.place.trimmingCharacters(in: .whitespacesAndNewlines)
        if !place.isEmpty { lines.append(place) }
        return lines.joined(separator: "\n")
    }
}
