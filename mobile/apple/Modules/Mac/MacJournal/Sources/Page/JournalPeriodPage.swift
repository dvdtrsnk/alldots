import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The page of one period, which scrolls by itself under the axis: a day has its week, events, Inbox and note, a month
/// its weeks and note, a year its quarters and note, in one centred column.
struct JournalPeriodPage: View {

    // MARK: - Dependencies
    let content: JournalPeriodContent
    @ObservedObject var diary: JournalStore
    @ObservedObject var capture: JournalCaptureStore
    @ObservedObject var draft: JournalCaptureDraft
    /// The weeks and quarters, by their period key, that the person opened (true) or closed; the one that holds today
    /// is open in a month and a year until they close it, and the others closed.
    @Binding var opened: [String: Bool]
    let topInset: CGFloat
    let scroll: PaperScroll
    let isInView: Bool

    // MARK: - State
    // The events and the Inbox stay open or closed from day to day and from launch to launch.
    @AppStorage("journal.events.isOpen")
    private var showsEvents = false
    @AppStorage("journal.inbox.isOpen")
    private var showsInbox = false

    // MARK: - Body
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                switch content.shown.kind {
                case .day: day
                case .month: month
                case .year: year
                // The diary selects neither: they are parts of a month and of a year.
                case .week, .quarter: EmptyView()
                }
                note
            }
            .frame(maxWidth: MacMetrics.readingWidth, alignment: .leading)
            .padding(.horizontal, MacMetrics.readingMargin)
            .padding(.top, Self.topGap)
            .padding(.bottom, Self.bottomGap)
            .frame(maxWidth: .infinity)
        }
        .contentMargins(.top, topInset, for: .scrollContent)
        .contentMargins(.top, topInset, for: .scrollIndicators)
        .paperScroll(scroll)
        .macPageOrder(isInView ? content.events.map(\.destination) : nil)
    }

    /// The room under the axis and under the page.
    private static let topGap: CGFloat = 14
    private static let bottomGap: CGFloat = 96
}

// MARK: - Subviews
private extension JournalPeriodPage {

    // MARK: Day
    @ViewBuilder var day: some View {
        if let week = content.weeks.first {
            // The day's own week needs neither its days, which the axis shows, nor the mark of today.
            JournalFoldingNote(
                title: weekTitle(week),
                page: week.page,
                isOpen: isOpen(week.page, byDefault: false),
                identifier: MacJournalIdentifiers.weekTogglePrefix + String(week.number)
            ) { opened[week.page.ref.period] = $0 }
        }
        JournalEventsSection(
            content: content,
            transcriptsEnabled: diary.state.transcriptsEnabled,
            isOpen: $showsEvents
        )
        if !content.unavailableProjects.isEmpty { unavailableLine }
        JournalInboxSection(
            content: content,
            diary: diary,
            capture: capture,
            draft: draft,
            isOpen: $showsInbox,
            isInView: isInView
        )
    }

    var unavailableLine: some View {
        Label {
            Text(verbatim: String(
                format: String(localized: "journal.events.unavailable", bundle: .module),
                locale: .current,
                content.unavailableProjects.formatted(.list(type: .and))
            ))
        } icon: {
            Image(systemName: "exclamationmark.triangle")
        }
        .font(MacTypography.caption)
        .foregroundStyle(.secondary)
        .padding(.bottom, MacMetrics.Spacing.small)
        .accessibilityIdentifier(MacJournalIdentifiers.eventsUnavailable)
    }

    // MARK: Month
    var month: some View {
        ForEach(content.weeks) { week in
            let isCurrent = week.firstDay <= diary.state.today && diary.state.today <= week.lastDay
            JournalFoldingNote(
                title: weekTitle(week),
                span: JournalDates.weekRange(first: week.firstDay, last: week.lastDay),
                page: week.page,
                isCurrent: isCurrent,
                isOpen: isOpen(week.page, byDefault: isCurrent),
                identifier: MacJournalIdentifiers.weekTogglePrefix + String(week.number)
            ) { opened[week.page.ref.period] = $0 }
        }
    }

    // MARK: Year
    var year: some View {
        ForEach(content.quarters) { quarter in
            let isCurrent = quarter.firstDay <= diary.state.today && diary.state.today <= quarter.lastDay
            JournalFoldingNote(
                title: String(
                    format: String(localized: "journal.quarter", bundle: .module), locale: .current, quarter.number
                ),
                span: JournalDates.quarterSpan(start: quarter.firstDay),
                page: quarter.page,
                isCurrent: isCurrent,
                isOpen: isOpen(quarter.page, byDefault: isCurrent),
                identifier: MacJournalIdentifiers.quarterTogglePrefix + String(quarter.number)
            ) { opened[quarter.page.ref.period] = $0 }
        }
    }

    func weekTitle(_ week: JournalWeek) -> String {
        String(format: String(localized: "journal.week", bundle: .module), locale: .current, week.number)
    }

    // MARK: Note
    /// The period's own note under its heading, which does not fold.
    @ViewBuilder var note: some View {
        if let page = content.page {
            Divider().padding(.vertical, MacMetrics.Spacing.medium)
            Text("journal.notes", bundle: .module)
                .font(MacTypography.sectionTitle)
                .frame(minHeight: 30)
                .accessibilityAddTraits(.isHeader)
            JournalNote(page: page, title: JournalDates.pageTitle(of: content.shown), minHeight: 200)
                .padding(.top, MacMetrics.Spacing.tiny)
        }
    }

    // MARK: Folding
    func isOpen(_ page: JournalPage, byDefault isOpenByDefault: Bool) -> Bool {
        opened[page.ref.period] ?? isOpenByDefault
    }
}

/// A week or a quarter: its heading, which opens and closes its note.
private struct JournalFoldingNote: View {

    let title: String
    var span: String?
    let page: JournalPage
    var isCurrent = false
    let isOpen: Bool
    let identifier: String
    /// Opens (true) or closes it.
    let onToggle: (Bool) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            JournalFoldHeader(
                title: Text(verbatim: title),
                span: span,
                isCurrent: isCurrent,
                isOpen: isOpen,
                identifier: identifier,
                onToggle: { onToggle(!isOpen) }
            )
            if isOpen {
                JournalNote(page: page, title: title)
                    .padding(.top, MacMetrics.Spacing.tiny)
                    .padding(.bottom, MacMetrics.Spacing.medium)
                    .transition(.opacity)
            }
        }
    }
}
