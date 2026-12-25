@preconcurrency internal import SharedSDK

// MARK: - JournalPeriodKind
extension JournalPeriodKind {

    init(_ kind: SharedSDK.JournalPeriodKind) {
        switch kind {
        case .year: self = .year
        case .quarter: self = .quarter
        case .month: self = .month
        case .week: self = .week
        case .day: self = .day
        }
    }

    var shared: SharedSDK.JournalPeriodKind {
        switch self {
        case .year: .year
        case .quarter: .quarter
        case .month: .month
        case .week: .week
        case .day: .day
        }
    }
}

// MARK: - JournalPageRef
extension JournalPageRef {

    init(_ ref: SharedSDK.JournalPageRef) {
        self.init(kind: JournalPeriodKind(ref.kind), period: ref.period)
    }

    var shared: SharedSDK.JournalPageRef { SharedSDK.JournalPageRef(kind: kind.shared, period: period) }
}

// MARK: - JournalPage
extension JournalPage {

    init(_ page: SharedSDK.JournalPageState) {
        self.init(ref: JournalPageRef(page.ref))
    }
}

// MARK: - JournalPhase
extension JournalPhase {

    init(_ phase: SharedSDK.JournalPhase, failure: SharedSDK.FailureKind?) {
        switch phase {
        case .loading: self = .loading
        case .content: self = .content
        case .error: self = .failure(failure.map(FailureKind.init))
        }
    }
}

// MARK: - JournalSelection
extension JournalSelection {

    init(_ selection: SharedSDK.JournalSelection) {
        self.init(kind: JournalPeriodKind(selection.kind), start: selection.start)
    }

    var shared: SharedSDK.JournalSelection { SharedSDK.JournalSelection(kind: kind.shared, start: start) }

    /// The page of the selected period; nil for a start that is no day.
    public var page: JournalPageRef? {
        SharedSDK.JournalPeriods.shared.page(selection: shared).map(JournalPageRef.init)
    }
}

// MARK: - JournalAxisCell
extension JournalAxisCell {

    init(_ cell: SharedSDK.JournalAxisCellState) {
        self.init(
            kind: JournalPeriodKind(cell.kind),
            start: cell.start,
            year: Int(cell.year),
            quarter: Int(cell.quarter),
            month: Int(cell.month),
            day: Int(cell.day),
            weekday: Int(cell.weekday),
            onPath: cell.onPath,
            current: cell.current,
            today: cell.today
        )
    }

    /// The cell of `year` past the years the rows hold, which a wide axis shows, for the diary that shows `selection`
    /// on the day `today`; nil for a year that is not written with four digits.
    public static func year(_ year: Int, selection: JournalSelection, today: String) -> JournalAxisCell? {
        SharedSDK.JournalPeriods.shared.axisYear(year: Int32(year), selection: selection.shared, today: today)
            .map(JournalAxisCell.init)
    }
}

// MARK: - JournalAxisRow
extension JournalAxisRow {

    init(_ row: SharedSDK.JournalAxisRowState) {
        self.init(kind: JournalPeriodKind(row.kind), cells: row.cells.map(JournalAxisCell.init))
    }
}

// MARK: - JournalWeek
extension JournalWeek {

    init(_ week: SharedSDK.JournalWeekState) {
        self.init(
            number: Int(week.number), firstDay: week.from, lastDay: week.to, page: JournalPage(week.page)
        )
    }
}

// MARK: - JournalQuarter
extension JournalQuarter {

    init(_ quarter: SharedSDK.JournalQuarterState) {
        self.init(
            number: Int(quarter.number), firstDay: quarter.from, lastDay: quarter.to, page: JournalPage(quarter.page)
        )
    }
}

// MARK: - JournalEvent
extension JournalEvent {

    init(_ event: SharedSDK.JournalEventState) {
        self.init(
            id: event.id,
            title: event.title,
            startMinutes: event.startMinutes.map { Int(truncating: $0) },
            endMinutes: event.endMinutes.map { Int(truncating: $0) },
            allDay: event.allDay,
            place: event.place,
            projectName: event.projectName,
            projectColor: event.projectColor,
            hasTranscript: event.hasTranscript,
            spaceId: event.spaceId
        )
    }
}

// MARK: - JournalBirthday
extension JournalBirthday {

    init(_ birthday: SharedSDK.JournalBirthdayState) {
        self.init(id: birthday.id, personName: birthday.personName)
    }
}

// MARK: - JournalInboxStatus
extension JournalInboxStatus {

    init(_ status: SharedSDK.JournalInboxStatus) {
        switch status {
        case .none: self = .none
        case .waiting: self = .waiting
        case .pending: self = .pending
        case .failed: self = .failed
        case .needsClarification: self = .needsClarification
        case .proposed: self = .proposed
        case .confirmed: self = .confirmed
        case .rejected: self = .rejected
        case .invalid: self = .invalid
        }
    }
}

// MARK: - JournalInboxItem
extension JournalInboxItem {

    init(_ item: SharedSDK.JournalInboxState) {
        self.init(
            id: item.id,
            time: item.time,
            text: item.text,
            emoji: item.emoji,
            status: JournalInboxStatus(item.status),
            attachments: item.attachments.map(InboxAttachment.init),
            typeId: item.typeId,
            target: item.targetItemId.map { JournalInboxTarget(itemId: $0, databaseKey: item.targetDatabaseKey) }
        )
    }
}

// MARK: - JournalPeriodContent
extension JournalPeriodContent {

    init(_ content: SharedSDK.JournalPeriodContent) {
        self.init(
            shown: JournalSelection(content.shown),
            page: content.page.map(JournalPage.init),
            weeks: content.weeks.map(JournalWeek.init),
            quarters: content.quarters.map(JournalQuarter.init),
            events: content.events.map(JournalEvent.init),
            birthdays: content.birthdays.map(JournalBirthday.init),
            inbox: content.inbox.map(JournalInboxItem.init),
            unavailableProjects: content.unavailableProjects
        )
    }
}
