import CoreKit
import MacKit
import SwiftUI

/// The results of the calendar's search at the trailing edge, by day, past days too; without a search, what is coming
/// as a list.
struct CalendarSearchPanel: View {

    // MARK: - Dependencies
    @StateObject private var store: ScreenStore<CalendarAgendaState, CalendarAgendaAction, CalendarAgendaEffect>
    let query: String
    let board: CalendarBoard
    let close: () -> Void

    static let width: CGFloat = 290

    // MARK: - Init
    init(
        model: @autoclosure @escaping () -> any CalendarAgendaScreenModel, query: String, board: CalendarBoard,
        close: @escaping () -> Void
    ) {
        _store = StateObject(wrappedValue: ScreenStore(model()))
        self.query = query
        self.board = board
        self.close = close
    }

    private var state: CalendarAgendaState { store.state }
    private var isSearching: Bool { !query.trimmingCharacters(in: .whitespaces).isEmpty }

    // MARK: - Body
    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text(isSearching ? "calendar.search.results" : "calendar.agenda.upcoming", bundle: .module)
                    .font(MacTypography.groupHeader)
                    .foregroundStyle(.secondary)
                Spacer()
                Button(action: close) { Image(systemName: "xmark") }
                    .macButton(.icon)
                    .macHelp(Text("details.close", bundle: .module))
                    .accessibilityIdentifier(MacCalendarIdentifiers.searchClose)
            }
            .padding(.leading, 12)
            .padding(.trailing, 6)
            .frame(height: 34)
            CalendarLine()
            content
            if !state.unavailableSpaces.isEmpty { CalendarUnavailableLine(names: state.unavailableSpaces) }
        }
        .frame(width: Self.width)
        .task(id: query) { store.send(.search(query)) }
        .observing(store)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacCalendarIdentifiers.searchPanel)
    }

    @ViewBuilder private var content: some View {
        if isSearching {
            switch state.searchPhase {
            case .idle, .searching: MacStatusView(.loading)
            case .empty:
                MacStatusView(.empty(
                    title: Text("calendar.agenda.noMatch", bundle: .module), symbol: "magnifyingglass"
                ))
            case .failure(let failure): MacStatusView(.failure(failure) { store.send(.search(query)) })
            case .results: list(state.matches, isAgenda: false)
            }
        } else {
            switch state.phase {
            case .loading: MacStatusView(.loading)
            case .failure(let failure): MacStatusView(.failure(failure) { store.send(.retry) })
            case .content where state.days.isEmpty:
                MacStatusView(.empty(title: Text("calendar.agenda.empty", bundle: .module), symbol: "calendar"))
            case .content: list(state.days, isAgenda: true)
            }
        }
    }

    private func list(_ days: [CalendarAgendaDay], isAgenda: Bool) -> some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0, pinnedViews: .sectionHeaders) {
                ForEach(days) { day in
                    Section {
                        ForEach(CalendarAgendaLine.lines(of: day)) { line in
                            CalendarAgendaRow(entry: line.entry) { show(line.entry, on: day.day) }
                                .visualEffect { row, proxy in
                                    row.opacity(Self.opacity(at: proxy.frame(in: .scrollView).minY))
                                }
                        }
                    } header: {
                        header(day.day)
                    }
                }
                if isAgenda, state.hasMore {
                    ProgressView()
                        .controlSize(.small)
                        .frame(maxWidth: .infinity)
                        .padding(8)
                        .onAppear { store.send(.loadMore) }
                }
                if isAgenda, let failure = state.moreFailure {
                    MacStatusView(.failure(failure.kind) { store.send(.loadMore) })
                }
            }
            .padding(.horizontal, 6)
            .padding(.bottom, 10)
        }
    }

    private func header(_ key: String) -> some View {
        let day = CalDay(key: key)
        let isThisYear = day?.parts.year == board.today.parts.year
        return Text(verbatim: day.map {
            isThisYear ? CalendarFormats.longDay($0) : CalendarFormats.fullDay($0)
        } ?? key)
        .font(MacTypography.groupHeader)
        .foregroundStyle(day == board.today ? Color(nsColor: CalendarPalette.today) : .primary)
        .padding(.horizontal, 6)
        .padding(.bottom, 3)
        .frame(maxWidth: .infinity, minHeight: Self.headerHeight, alignment: .bottomLeading)
        // A row that has faded out under it takes no click.
        .contentShape(.rect)
        .onTapGesture {}
    }

    private static let headerHeight: CGFloat = 26

    /// A row fades out under the pinned day: neither has a fill, so that both also stand on glass.
    nonisolated static func opacity(at top: CGFloat) -> Double {
        min(max((top - 14) / 12, 0), 1)
    }

    /// Goes to the day of the entry and selects it there.
    private func show(_ entry: CalendarAgendaEntry, on key: String) {
        guard let day = CalDay(key: key) else { return }
        board.show(CalendarWanted(
            kind: entry.kind == .event ? .event : .task, id: entry.id, day: day, spaceId: entry.spaceId
        ))
    }
}

/// An entry on one of its days. A repeating event and one of several days are in the list on each of them, and of rows
/// with the same id only the first is drawn.
struct CalendarAgendaLine: Identifiable {

    let day: String
    let entry: CalendarAgendaEntry
    var id: [String] { [day, entry.id] }

    static func lines(of day: CalendarAgendaDay) -> [Self] {
        day.entries.map { Self(day: day.day, entry: $0) }
    }
}

/// One entry of the list: its mark, its title, its time and its place.
private struct CalendarAgendaRow: View {

    let entry: CalendarAgendaEntry
    let open: () -> Void

    var body: some View {
        Button(action: open) {
            HStack(alignment: .firstTextBaseline, spacing: 7) {
                Image(systemName: symbol).font(.system(size: 10.5)).foregroundStyle(.secondary).frame(width: 13)
                VStack(alignment: .leading, spacing: 1) {
                    Text(verbatim: title)
                        .strikethrough(entry.done)
                        .foregroundStyle(entry.done ? .secondary : .primary)
                        .lineLimit(2)
                        .multilineTextAlignment(.leading)
                    if let place = entry.place, !place.isEmpty {
                        Text(verbatim: place).font(MacTypography.caption).foregroundStyle(.secondary).lineLimit(1)
                    }
                    if entry.missed {
                        Text("calendar.task.missed", bundle: .module)
                            .font(MacTypography.caption).foregroundStyle(Color(nsColor: CalendarPalette.warning))
                    }
                }
                Spacer(minLength: 4)
                Text(verbatim: time)
                    .font(MacTypography.caption)
                    .monospacedDigit()
                    .foregroundStyle(.secondary)
                    .fixedSize()
            }
            .padding(.horizontal, 6)
            .padding(.vertical, 4)
            .macRow()
        }
        .buttonStyle(.plain)
        .help([title, time, entry.place ?? ""].filter { !$0.isEmpty }.joined(separator: "\n"))
        .accessibilityIdentifier(MacCalendarIdentifiers.result(entry.id))
    }

    private var title: String {
        entry.title.isEmpty ? String(localized: "calendar.untitled", bundle: .module) : entry.title
    }

    private var time: String {
        guard let start = CalendarPickerDates.minutes(ofText: entry.timeFrom) else {
            return entry.kind == .event ? String(localized: "calendar.allDay", bundle: .module) : ""
        }
        guard let end = CalendarPickerDates.minutes(ofText: entry.timeTo) else { return CalendarFormats.clock(start) }
        return CalendarFormats.range(start, end)
    }

    private var symbol: String {
        switch entry.kind {
        case .event: "calendar"
        case .task where entry.done: "smallcircle.filled.circle"
        case .task where entry.missed: "circle.dashed"
        case .task: "circle"
        }
    }
}
