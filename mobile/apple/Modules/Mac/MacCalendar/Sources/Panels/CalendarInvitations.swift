import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The invitations that wait for an answer and the answered ones: in a popover of the calendar, and as a page.
struct CalendarInvitations: View {

    // MARK: - Dependencies
    @StateObject private var store: ScreenStore<InvitationsState, InvitationsAction, Never>

    // MARK: - Init
    init(model: @autoclosure @escaping () -> any InvitationsScreenModel) {
        _store = StateObject(wrappedValue: ScreenStore(model()))
    }

    private var state: InvitationsState { store.state }

    // MARK: - Body
    var body: some View {
        content
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .macPageBar { tabs }
            .scrollEdgeEffectStyle(.hard, for: .top)
            .observing(store)
            .alert(
                Text("calendar.problem.title", bundle: .module),
                isPresented: Binding(get: { state.problem }, set: { if !$0 { store.send(.dismissProblem) } }),
                actions: { Button { } label: { Text("calendar.problem.dismiss", bundle: .module) } },
                message: { Text(verbatim: state.problemFailure.macMessage) }
            )
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(MacCalendarIdentifiers.invitations)
    }

    /// The widest the invitations get on a page.
    private static let width: CGFloat = 520

    private var tabs: some View {
        MacSegmentTrack {
            tab(.pending, Text(verbatim: pendingWords))
            tab(.answered, Text("invitations.tab.answered", bundle: .module))
        }
        .padding(10)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text("invitations.tabs", bundle: .module))
        .accessibilityIdentifier(MacCalendarIdentifiers.invitationTabs)
    }

    private func tab(_ tab: InvitationsTab, _ words: Text) -> some View {
        Button { store.send(.showTab(tab)) } label: { words }
            .buttonStyle(.macSegment(isSelected: state.tab == tab))
    }

    @ViewBuilder private var content: some View {
        switch state.phase {
        case .loading: MacStatusView(.loading)
        case .failure(let failure): MacStatusView(.failure(failure) { store.send(.retry) })
        case .content where state.items.isEmpty: empty
        case .content:
            ScrollView {
                LazyVStack(spacing: 0) {
                    ForEach(state.items) { item in
                        CalendarInvitationRow(item: item, isWaiting: state.answering != nil) { reply in
                            store.send(
                                .answer(invitationId: item.id, reply: reply), keepingWhile: { $0.answering != nil }
                            )
                        }
                        if item.id != state.items.last?.id { Divider().padding(.leading, 24) }
                    }
                }
                .padding(.vertical, 4)
                .frame(maxWidth: Self.width)
                .frame(maxWidth: .infinity)
            }
        }
    }

    private var empty: some View {
        let isPending = state.tab == .pending
        return MacStatusView(.empty(
            title: Text(
                isPending ? "invitations.empty.pending.title" : "invitations.empty.answered.title", bundle: .module
            ),
            message: Text(
                isPending ? "invitations.empty.pending.message" : "invitations.empty.answered.message", bundle: .module
            ),
            symbol: isPending ? "tray" : "checkmark.circle"
        ))
    }

    private var pendingWords: String {
        guard state.pending > 0 else { return String(localized: "invitations.tab.pending", bundle: .module) }
        let format = String(localized: "invitations.tab.pendingCount", bundle: .module)
        return String(format: format, locale: .current, state.pending)
    }
}

/// One invitation: who invites, to what, when and where, and its answers or the one it got.
private struct CalendarInvitationRow: View {

    // MARK: - Dependencies
    let item: InvitationItem
    let isWaiting: Bool
    let answer: (InvitationReply) -> Void

    // MARK: - Body
    var body: some View {
        HStack(alignment: .top, spacing: 9) {
            Capsule()
                .fill(item.kind == .invite ? Theme.Colors.appAccent : Color.teal)
                .frame(width: 3)
            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .firstTextBaseline) {
                    Text(verbatim: item.kicker).font(MacTypography.caption).foregroundStyle(.secondary)
                    Spacer(minLength: 4)
                    if let words = item.statusWords {
                        Text(verbatim: words)
                            .font(MacTypography.groupHeader)
                            .foregroundStyle(item.statusTint)
                    }
                }
                Text(verbatim: item.title).font(MacTypography.bodyStrong)
                if let when = item.when { Text(verbatim: when) }
                if let place = item.place, !place.isEmpty { Text(verbatim: place).foregroundStyle(.secondary) }
                if item.status == .pending { answers.padding(.top, 4) }
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .padding(.horizontal, 12)
        .padding(.vertical, 9)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacCalendarIdentifiers.invitation(item.id))
    }

    private var answers: some View {
        HStack(spacing: 6) {
            if item.kind == .invite {
                button(.accept, "invitations.accept", id: "accept")
                button(.tentative, "invitations.tentative", id: "tentative")
                button(.decline, "invitations.decline", id: "decline")
            } else {
                button(.acknowledge, "invitations.acknowledge", id: "acknowledge")
            }
        }
        .disabled(isWaiting)
    }

    private func button(_ reply: InvitationReply, _ title: LocalizedStringKey, id: String) -> some View {
        Button { answer(reply) } label: { Text(title, bundle: .module).frame(maxWidth: .infinity) }
            .buttonStyle(.macOutline())
            .accessibilityIdentifier(MacCalendarIdentifiers.invitationAnswer(id))
    }
}

// MARK: - Words
extension InvitationItem {

    /// Who invites, or that something was put on a shared calendar and by whom.
    var kicker: String {
        switch kind {
        case .invite:
            guard let organizerName, !organizerName.isEmpty else {
                return String(localized: "invitations.kicker.inviteAnonymous", bundle: .module)
            }
            return CalendarItem.words("invitations.kicker.invite", organizerName)
        case .sharedCalendarNotice:
            let words = String(localized: "invitations.kicker.notice", bundle: .module)
            return [words, organizerName].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
        }
    }

    /// The answer it got; nothing while it waits for one.
    var statusWords: String? {
        switch status {
        case .pending: nil
        case .accepted: String(localized: "invitations.status.accepted", bundle: .module)
        case .tentative: String(localized: "invitations.status.tentative", bundle: .module)
        case .declined: String(localized: "invitations.status.declined", bundle: .module)
        case .acknowledged: String(localized: "invitations.status.acknowledged", bundle: .module)
        case .cancelled: String(localized: "invitations.status.cancelled", bundle: .module)
        }
    }

    var statusTint: Color {
        switch status {
        case .accepted: .green
        case .tentative: .orange
        case .declined, .cancelled: Theme.Colors.destructive
        case .pending, .acknowledged: .secondary
        }
    }

    /// The day and the time in the zone of the invitation, `Fri 10/23 · 7:00 PM–10:00 PM`.
    var when: String? {
        guard allDay else { return CalendarInvitationTime.words(from: startsAt, to: endsAt, zone: timeZone) }
        return CalendarInvitationTime.words(
            firstDay: firstDay, lastDay: lastDay, allDayWords: String(localized: "calendar.allDay", bundle: .module)
        )
    }
}

/// Reads and writes when an invitation takes place.
enum CalendarInvitationTime {

    static func instant(_ text: String) -> Date? {
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return fractional.date(from: text) ?? ISO8601DateFormatter().date(from: text)
    }

    /// The days of an all-day invitation, which are the same everywhere.
    static func words(
        firstDay: String?, lastDay: String?, allDayWords: String, locale: Locale = .current
    ) -> String? {
        guard let first = firstDay.flatMap(CalDay.init(key:)), let last = lastDay.flatMap(CalDay.init(key:)) else {
            return nil
        }
        let style = Style(zone: .gmt, locale: locale)
        let days = [first, max(first, last)].map { style.day(Date(timeIntervalSince1970: Double($0.number) * 86_400)) }
        return "\(first < last ? days.joined(separator: " – ") : days[0]) · \(allDayWords)"
    }

    /// The day and the times of an invitation in its own zone; an unknown one falls back to this Mac's.
    static func words(
        from startText: String?, to endText: String?, zone: String?, locale: Locale = .current
    ) -> String? {
        guard let start = startText.flatMap(instant) else { return nil }
        let style = Style(zone: zone.flatMap(TimeZone.init(identifier:)) ?? .current, locale: locale)
        guard let end = endText.flatMap(instant), end > start else {
            return "\(style.day(start)) · \(style.time(start))"
        }
        guard style.calendar.isDate(start, inSameDayAs: end) else {
            return "\(style.day(start)) · \(style.time(start)) – \(style.day(end)) \(style.time(end))"
        }
        return "\(style.day(start)) · \(style.time(start))–\(style.time(end))"
    }

    private struct Style {

        let calendar: Calendar

        init(zone: TimeZone, locale: Locale) {
            var calendar = Calendar(identifier: .gregorian)
            calendar.timeZone = zone
            calendar.locale = locale
            self.calendar = calendar
        }

        func day(_ date: Date) -> String { write(date, "EEEdM") }
        func time(_ date: Date) -> String { write(date, "jm") }

        private func write(_ date: Date, _ template: String) -> String {
            let formatter = DateFormatter()
            formatter.calendar = calendar
            formatter.timeZone = calendar.timeZone
            formatter.locale = calendar.locale
            formatter.setLocalizedDateFormatFromTemplate(template)
            return formatter.string(from: date)
        }
    }
}
