import CoreKit
import DesignSystem
import SwiftUI

/// The calendar as a list: the stored events and tasks from a day on, a section a day, with a search over the whole
/// calendar, past days too. Scrolling to the end reads the next page; an entry opens in Podrobnosti.
struct CalendarAgendaScreen: View {

    // MARK: - Dependencies
    @StateObject private var viewModel: CalendarAgendaViewModel

    // MARK: - State
    @State private var query = ""
    @State private var searching: Bool

    // MARK: - Init
    init(searching: Bool = false, viewModel: @autoclosure @escaping () -> CalendarAgendaViewModel) {
        _searching = State(initialValue: searching)
        _viewModel = StateObject(wrappedValue: viewModel())
    }

    // MARK: - Body
    var body: some View {
        content
            .navigationTitle(Text("calendar.agenda", bundle: .module))
            .inlineNavigationTitle()
            .searchable(text: $query, isPresented: $searching, prompt: Text("calendar.agenda.search", bundle: .module))
            .onChange(of: query) { _, text in viewModel.search(text) }
            .accessibilityIdentifier(CalendarIdentifiers.agendaList)
            .safeAreaInset(edge: .top, spacing: 0) {
                if !viewModel.state.unavailableSpaces.isEmpty {
                    CalendarSpacesNotice(spaces: viewModel.state.unavailableSpaces)
                }
            }
            .task { await viewModel.observe() }
    }
}

// MARK: - Subviews
private extension CalendarAgendaScreen {

    @ViewBuilder var content: some View {
        if viewModel.state.searchPhase == .idle {
            agenda
        } else {
            searchResults
        }
    }

    @ViewBuilder var agenda: some View {
        switch viewModel.state.phase {
        case .loading:
            StatusView(.loading)
        case .failure(let failure):
            StatusView(.failure(message: Text(FailureKind.message(for: failure)), retry: viewModel.retry))
        case .content:
            if viewModel.state.days.isEmpty && !viewModel.state.hasMore {
                unavailable("calendar.agenda.empty")
            } else {
                list(viewModel.state.days, more: viewModel.state.hasMore)
            }
        }
    }

    @ViewBuilder var searchResults: some View {
        switch viewModel.state.searchPhase {
        case .idle, .searching:
            StatusView(.loading)
        case .empty:
            unavailable("calendar.agenda.noMatch")
        case .failure(let failure):
            StatusView(.failure(message: Text(FailureKind.message(for: failure)), retry: { viewModel.search(query) }))
        case .results:
            list(viewModel.state.matches, more: false)
        }
    }

    func unavailable(_ title: LocalizedStringKey) -> some View {
        ContentUnavailableView {
            Label { Text(title, bundle: .module) } icon: { Image(systemName: "calendar") }
        }
    }

    func list(_ days: [CalendarAgendaDay], more hasMore: Bool) -> some View {
        List {
            ForEach(days) { day in
                Section {
                    ForEach(day.entries) { entry in
                        Button { viewModel.open(entry) } label: { CalendarAgendaRow(entry: entry) }
                            .listRowButton()
                            .tint(.primary)
                            .accessibilityIdentifier(CalendarIdentifiers.agendaEntryPrefix + entry.key)
                    }
                } header: {
                    Text(CalendarDates.dayTitle(day.day))
                }
            }
            if hasMore {
                more
            }
        }
        .groupedListStyle()
    }

    @ViewBuilder var more: some View {
        Section {
            if let failure = viewModel.state.moreFailure {
                Button(action: viewModel.loadMore) {
                    Label { Text(FailureKind.message(for: failure.kind)) } icon: {
                        Image(systemName: "arrow.clockwise")
                    }
                }
                .accessibilityIdentifier(CalendarIdentifiers.agendaMore)
            } else {
                Color.clear.frame(height: 1)
                    .frame(maxWidth: .infinity)
                    .onAppear(perform: viewModel.loadMore)
                    .accessibilityIdentifier(CalendarIdentifiers.agendaMore)
            }
        }
    }
}

/// One event or task of the agenda: when, what and where.
private struct CalendarAgendaRow: View {

    // MARK: - Dependencies
    let entry: CalendarAgendaEntry

    // MARK: - Body
    var body: some View {
        LabeledContent {
            Text(when)
        } label: {
            Label {
                // A finished task is quieter, as a completed reminder in the system Calendar is, and not struck out.
                Text(entry.title).foregroundStyle(entry.done ? .secondary : .primary)
                if let place = entry.place { Text(place) }
                if let missed = entry.missedDescription { Text(missed).foregroundStyle(Color.orange) }
            } icon: {
                Image(systemName: entry.symbolName)
                    .foregroundStyle(iconTint)
            }
        }
    }

    /// An event's symbol and a finished task's are in colour, a missed task's ring is orange as a warning, as in the
    /// calendar; an open task's ring is quiet.
    private var iconTint: Color {
        if entry.kind == .event || entry.done { return Color.accentColor }
        return entry.missed ? Color.orange : Color.secondary
    }

    private var when: String {
        guard let start = entry.timeFrom else { return String(localized: "calendar.agenda.allDay", bundle: .module) }
        guard let end = entry.timeTo else { return start }
        return "\(start) – \(end)"
    }
}

// MARK: - Preview
#Preview("Agenda") {
    NavigationStack {
        CalendarAgendaScreen(viewModel: CalendarAgendaViewModel(
            model: ScriptedCalendarAgendaScreenModel(state: CalendarAgendaState(
                phase: .content,
                days: [
                    CalendarAgendaDay(day: "2026-11-16", entries: [
                        CalendarAgendaEntry(id: "t1", kind: .task, title: "Poslat nabídku", allDay: true, done: true),
                        CalendarAgendaEntry(id: "t2", kind: .task, title: "Protáhnout se", allDay: true, missed: true),
                        CalendarAgendaEntry(
                            id: "e1", kind: .event, title: "Schůzka", timeFrom: "14:00", timeTo: "15:00", place: "Praha"
                        )
                    ])
                ]
            )),
            router: PreviewCalendarRouter()
        ))
    }
}
