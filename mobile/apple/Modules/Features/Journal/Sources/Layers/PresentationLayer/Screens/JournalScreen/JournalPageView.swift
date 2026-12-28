import CoreKit
import DesignSystem
import NoteEditor
import SwiftUI

/// The cards of one period of the diary, from the state given: a day shows its week, events, Inbox and note; a month
/// shows its note and lists its weeks; a year shows its note and lists its quarters. While a turn of the page goes on,
/// two of these lie side by side, the page leaving with the state it had and the page coming with the diary's.
struct JournalPageView: View {

    // MARK: - Dependencies
    let state: JournalState
    let notes: JournalNotes
    let focus: NoteEditorFocus
    @ObservedObject var capture: JournalCaptureViewModel
    /// The weeks and quarters, by their period key, and the day's events and Inbox, by their section key, whose open
    /// state the person flipped from what the page shows by default.
    @Binding var flippedSections: Set<String>
    /// Told when the person opens or closes a week, quarter or section.
    let onFold: () -> Void
    let onOpenEvent: (JournalEvent) -> Void
    /// The id of the Inbox attachment being made ready to preview.
    let openingAttachment: String?
    let onOpenAttachment: (JournalInboxItem, InboxAttachment) -> Void
    /// Opens what the processing of an Inbox item made.
    let onOpenTarget: (JournalInboxItem) -> Void
    let onCaptured: () -> Void

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: Self.sectionSpacing) {
            header
            switch shownPeriod.kind {
            case .day: dayContent
            case .month: monthContent
            case .year: yearContent
            case .quarter, .week: periodNote
            }
        }
        .padding(.horizontal, Self.margin)
    }

    /// The room between the page's text and the edges of the screen.
    static var margin: CGFloat { Theme.Spacing.medium }
    /// The room between two sections of the page, which lie on it without cards.
    static var sectionSpacing: CGFloat { Theme.Spacing.large }
    /// The keys the events and the Inbox of a day are opened or closed by, in `flippedSections`: one for every day,
    /// so a section the person opened or closed stays so from day to day.
    static var eventsSectionKey: String { "events" }
    static var inboxSectionKey: String { "inbox" }
}

// MARK: - Subviews
private extension JournalPageView {

    /// What a week or a quarter is, under the bar; a day's, a month's and a year's heading says all in the bar.
    @ViewBuilder var header: some View {
        if let subtitle {
            Text(subtitle)
                .font(.subheadline)
                .foregroundStyle(Theme.Colors.secondaryText)
        }
    }

    // MARK: Day
    @ViewBuilder var dayContent: some View {
        if let week = state.weeks.first {
            // The day's own week: its days are the day's, so its title says all, and it is the only week, so it is
            // not marked as today's.
            weekCard(week, openByDefault: false, showsSpan: false, marksToday: false)
        }
        eventsSection
        unavailableEventsNotice
        inboxSection
        notesSection
    }

    var eventsSection: some View {
        let events = state.events
        let birthdays = state.birthdays
        return section(
            Text("journal.events", bundle: .module),
            count: events.count,
            collapsing: .init(key: Self.eventsSectionKey, identifier: JournalIdentifiers.eventsToggle)
        ) {
            if events.isEmpty && birthdays.isEmpty {
                Text("journal.events.none", bundle: .module).foregroundStyle(Theme.Colors.secondaryText)
            } else {
                ForEach(birthdays) { birthday in
                    JournalBirthdayRow(birthday: birthday)
                    if birthday.id != birthdays.last?.id || !events.isEmpty { rowDivider }
                }
                ForEach(events) { event in
                    JournalEventRow(event: event, meta: state.meta(of: event)) { onOpenEvent(event) }
                    if event.id != events.last?.id { rowDivider }
                }
            }
        }
    }

    /// Below the events and outside their section, which is closed by default: the shared projects whose events could
    /// not be read.
    @ViewBuilder var unavailableEventsNotice: some View {
        if let text = JournalUnavailableEvents.text(state.unavailableProjects) {
            Label {
                Text(verbatim: text)
            } icon: {
                Image(systemName: "exclamationmark.triangle")
            }
            .font(.footnote)
            .foregroundStyle(Theme.Colors.secondaryText)
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier(JournalIdentifiers.eventsUnavailable)
        }
    }

    /// Every day has its Inbox; today's also takes something new to write down.
    var inboxSection: some View {
        let items = state.inbox
        let isToday = shownPeriod.start == state.today
        return section(
            Text("journal.inbox", bundle: .module),
            count: items.count,
            collapsing: .init(key: Self.inboxSectionKey, identifier: JournalIdentifiers.inboxToggle)
        ) {
            if items.isEmpty && !isToday {
                Text("journal.inbox.none", bundle: .module).foregroundStyle(Theme.Colors.secondaryText)
            }
            ForEach(items) { item in
                JournalInboxRow(
                    item: item,
                    openingAttachment: openingAttachment,
                    capture: capture,
                    onOpenAttachment: { attachment in onOpenAttachment(item, attachment) },
                    onOpenTarget: { onOpenTarget(item) }
                )
                if item.id != items.last?.id || isToday { rowDivider }
            }
            if isToday {
                JournalCaptureRow(viewModel: capture, day: state.today)
            }
        }
        .onChange(of: capture.captured) { _, _ in onCaptured() }
    }

    // MARK: Month
    var monthContent: some View {
        VStack(alignment: .leading, spacing: Self.sectionSpacing) {
            ForEach(state.weeks) { week in
                weekCard(week, openByDefault: week.contains(day: state.today))
            }
            notesSection
        }
    }

    // MARK: Year
    var yearContent: some View {
        VStack(alignment: .leading, spacing: Self.sectionSpacing) {
            ForEach(state.quarters) { quarter in
                quarterCard(quarter)
            }
            notesSection
        }
    }

    // MARK: Own note
    /// The period's own note under a divider; a day, a month and a year have one.
    @ViewBuilder var notesSection: some View {
        if let page = state.page {
            VStack(alignment: .leading, spacing: Self.sectionSpacing) {
                Divider()
                notes.editor(page, focus: focus)
            }
        }
    }

    /// The note of a quarter or a week shown as its own period, straight on the page.
    @ViewBuilder var periodNote: some View {
        if let page = state.page {
            card { notes.editor(page, focus: focus) }
        }
    }

    // MARK: Pieces
    /// A week; `showsSpan` adds its days at the trailing edge, as a month lists them, and `marksToday` puts the title
    /// of the week that holds today in gold.
    func weekCard(
        _ week: JournalWeek,
        openByDefault: Bool,
        showsSpan: Bool = true,
        marksToday: Bool = true
    ) -> some View {
        collapsibleCard(
            page: week.page,
            title: cardTitle(
                String(format: String(localized: "journal.week", bundle: .module), week.number),
                isCurrent: marksToday && week.contains(day: state.today)
            ),
            span: showsSpan ? JournalDates.weekRange(first: week.firstDay, last: week.lastDay) : nil,
            openByDefault: openByDefault,
            identifier: JournalIdentifiers.weekTogglePrefix + String(week.number)
        )
    }

    /// A quarter of the shown year, open by default when it holds today.
    func quarterCard(_ quarter: JournalQuarter) -> some View {
        let holdsToday = quarter.firstDay <= state.today && state.today <= quarter.lastDay
        return collapsibleCard(
            page: quarter.page,
            title: cardTitle(
                String(format: String(localized: "journal.quarter", bundle: .module), quarter.number),
                isCurrent: holdsToday
            ),
            span: JournalDates.quarterSpan(start: quarter.firstDay),
            openByDefault: holdsToday,
            identifier: JournalIdentifiers.quarterTogglePrefix + String(quarter.number)
        )
    }

    /// The title of a week or a quarter: in gold for the one that holds today (`isCurrent`), as the axis has today's
    /// periods.
    func cardTitle(_ title: String, isCurrent: Bool) -> Text {
        Text(title).foregroundStyle(isCurrent ? Theme.Colors.today : Color.primary)
    }

    /// A week or a quarter: its title and days in a row that opens and closes its note.
    func collapsibleCard(
        page: JournalPage,
        title: Text,
        span: String?,
        openByDefault: Bool,
        identifier: String
    ) -> some View {
        let isOpen = flippedSections.contains(page.ref.period) != openByDefault
        return VStack(alignment: .leading, spacing: Theme.Spacing.small) {
            Button { toggle(page.ref.period) } label: {
                HStack(spacing: Theme.Spacing.medium) {
                    chevron(isOpen: isOpen)
                    title.font(.title3.weight(.bold))
                    Spacer(minLength: 0)
                    if let span {
                        Text(span)
                            .foregroundStyle(Theme.Colors.secondaryText)
                    }
                }
                .padding(.vertical, 4)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityValue(Text(isOpen ? "journal.week.expanded" : "journal.week.collapsed", bundle: .module))
            .accessibilityIdentifier(identifier)
            if isOpen {
                notes.editor(page, focus: focus)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

// MARK: - Titles
private extension JournalPageView {

    /// The period the cards belong to: while a new selection loads, still the one shown before, so its content keeps
    /// its own layout and subtitle.
    var shownPeriod: JournalSelection { state.shown ?? state.selection }

    var subtitle: String? {
        switch shownPeriod.kind {
        case .day: return nil
        case .week:
            let year = JournalDates.year(shownPeriod.start)
            let key = shownPeriod.start == state.today ? "journal.subtitle.dayToday" : "journal.subtitle.day"
            return String(format: String(localized: String.LocalizationValue(key), bundle: .module), year)
        case .month, .year: return nil
        case .quarter: return JournalDates.quarterSpan(start: shownPeriod.start)
        }
    }
}
