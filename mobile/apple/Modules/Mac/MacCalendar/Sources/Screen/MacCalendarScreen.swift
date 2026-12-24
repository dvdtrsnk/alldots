import CoreKit
import MacKit
import SwiftUI

/// The calendar: the calendars at the leading edge, the chosen view in the middle, and at the trailing edge the search
/// or, in the day view, the details of the day.
struct MacCalendarScreen: View {

    // MARK: - Dependencies
    let models: any ScreenModelFactory
    @StateObject private var board: CalendarBoard
    @StateObject private var calendars: CalendarListStore
    @Environment(\.macNavigator)
    private var navigator
    @Environment(\.macPageIsActive)
    private var isActive

    // MARK: - State
    @AppStorage(CalendarBoard.Keys.showsPanel)
    private var showsPanel = true
    /// The calendars lie over the grid, in a page too narrow for both beside each other.
    @State private var isPanelOut = false
    @State private var width: CGFloat = 1000
    @State private var isSearching: Bool
    @State private var query = ""
    @State private var showsInvitations = false
    @FocusState private var isTyping: Bool

    // MARK: - Init
    init(place: MacCalendarPlace, models: any ScreenModelFactory) {
        self.models = models
        _board = StateObject(wrappedValue: CalendarBoard(
            place: place,
            model: models.makeCalendar(initialDay: place.day ?? IsoDay.today()),
            makeAhead: { models.makeCalendar(initialDay: $0) }
        ))
        _calendars = StateObject(wrappedValue: ScreenStore(models.makeCalendarList()))
        _isSearching = State(initialValue: place.isSearching)
    }

    // MARK: - Body
    var body: some View {
        content
            .macPage(
                title: String(localized: "calendar.title", bundle: .module),
                status: { cutItem },
                actions: { headerActions },
                menu: { EmptyView() }
            )
            .macCommands(commands)
            .macSempSubject(board.selectedItem?.sempTarget)
            .onMacKeyDown { press in
                if isPanelOut, press.key == .escape {
                    isPanelOut = false
                    return true
                }
                return board.handle(press)
            }
            .background { hosts }
            .modifier(CalendarQuestions(board: board, calendars: calendars))
            .observing(board.store)
            .observing(calendars) { effect in
                switch effect {
                case .openSleep: navigator.open(.sleep(), MacDisposition.requested ?? .current)
                }
            }
            .modifier(CalendarNotices(board: board, isActive: isActive))
            .onChange(of: defaultColor, initial: true) { _, color in board.defaultColor = color }
            .onAppear {
                // Without the page itself, which holds the board and would then never be released.
                let navigator = navigator
                board.open = { destination, disposition in
                    if let disposition {
                        navigator.open(destination, disposition)
                    } else {
                        navigator.follow(destination)
                    }
                }
                board.askSemp = { navigator.showSemp(nil, about: [$0]) }
                if isSearching { isTyping = true }
            }
            .onDisappear { board.desk.leave(board) }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(MacCalendarIdentifiers.page)
    }

    private var defaultColor: String {
        (writable.first(where: \.isDefault) ?? writable.first)?.color ?? ""
    }
}

// MARK: - Content
private extension MacCalendarScreen {

    @ViewBuilder var content: some View {
        switch board.state.phase {
        case .loading: MacStatusView(.loading)
        case .failure(let failure): MacStatusView(.failure(failure) { board.send(.navigation(.retry)) })
        case .content: columns.macKeepsClearOfBars()
        }
    }

    var columns: some View {
        HStack(spacing: 0) {
            if showsPanel, !isNarrow {
                panel
                    .transition(.move(edge: .leading).combined(with: .opacity))
                Divider()
            }
            VStack(spacing: 0) {
                CalendarTitleBar(board: board)
                GeometryReader { proxy in
                    HStack(spacing: 0) {
                        grid(showsDetails: !hasSide(proxy.size.width))
                        if hasSide(proxy.size.width) {
                            Divider()
                            CalendarSidePanel(board: board, calendars: writable, models: models)
                        }
                    }
                }
            }
            if isSearching, !isNarrow {
                Divider()
                search
                    .transition(.move(edge: .trailing).combined(with: .opacity))
            }
        }
        .overlay(alignment: .leading) { if isNarrow, isPanelOut { floatingPanel } }
        .overlay(alignment: .trailing) {
            if isNarrow, isSearching {
                search.modifier(CalendarFloating()).transition(.move(edge: .trailing).combined(with: .opacity))
            }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { new in
            width = new
            if !isNarrow { isPanelOut = false }
        }
        .animation(MacMetrics.animation, value: showsPanel)
        .animation(MacMetrics.animation, value: isPanelOut)
        .animation(MacMetrics.animation, value: isSearching)
        .clipped()
    }

    /// The days of a week need the width of the calendars' panel, as beside a peek.
    var isNarrow: Bool { width < 780 }

    var panel: some View {
        CalendarsPanel(store: calendars, board: board, showsMonth: board.mode != .day)
    }

    /// The calendars over the grid; a click beside them puts them away.
    var floatingPanel: some View {
        ZStack(alignment: .leading) {
            Color.clear
                .contentShape(.rect)
                .onTapGesture { isPanelOut = false }
                .accessibilityHidden(true)
            panel.modifier(CalendarFloating())
        }
        .transition(.move(edge: .leading).combined(with: .opacity))
    }

    var search: some View {
        CalendarSearchPanel(
            model: models.makeCalendarAgenda(from: board.state.today), query: query, board: board
        ) { endSearch() }
    }

    func togglePanel() {
        if isNarrow { isPanelOut.toggle() } else { showsPanel.toggle() }
    }

    /// The day view has its details beside it where there is room for both.
    func hasSide(_ width: CGFloat) -> Bool { board.mode == .day && width > 640 }

    /// The calendars an event can be put on.
    var writable: [CalendarRow] {
        calendars.state.calendars.filter(\.takesNewEvents)
    }

    func grid(showsDetails: Bool) -> some View {
        Group {
            switch board.mode {
            case .day: CalendarTimelineGrid(board: board, span: 1, input: board.timelineInput).id("day")
            case .week: CalendarTimelineGrid(board: board, span: 7, input: board.timelineInput).id("week")
            case .month: CalendarMonthGridView(board: board, input: board.monthInput)
            case .year: CalendarYearView(board: board)
            }
        }
        .background(Color(nsColor: CalendarPalette.page))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacCalendarIdentifiers.grid)
        .overlay(alignment: .topLeading) {
            CalendarPopovers(board: board, calendars: writable, models: models, showsDetails: showsDetails)
        }
    }

    /// What follows the forms of new items while the page keeps them.
    var hosts: some View {
        ZStack {
            ForEach(board.sentItems + [board.newItem].compactMap { $0 }) { form in
                CalendarNewItemHost(form: form, board: board)
            }
        }
    }

    func endSearch() {
        isSearching = false
        isTyping = false
        query = ""
    }
}

// MARK: - Header
private extension MacCalendarScreen {

    /// The item that was cut and waits to be pasted.
    @ViewBuilder var cutItem: some View {
        if let clipboard = board.state.clipboard, clipboard.mode == .cut {
            Text(verbatim: CalendarItem.words("calendar.clipboard.cut", clipboard.title))
                .font(MacTypography.caption)
                .lineLimit(1)
                .frame(maxWidth: 240)
                .accessibilityIdentifier(MacCalendarIdentifiers.clipboard)
        }
    }

    var headerActions: some View {
        HStack(spacing: 2) {
            Button { togglePanel() } label: { Image(systemName: "sidebar.squares.left") }
                .macHelp(Text("calendar.calendars", bundle: .module))
                .accessibilityIdentifier(MacCalendarIdentifiers.panelToggle)
            Button { showsInvitations = true } label: { Image(systemName: "tray") }
                .overlay(alignment: .topTrailing) { badge }
                .macHelp(Text("calendar.invitations", bundle: .module))
                .accessibilityValue(Text(verbatim: "\(board.state.pendingInvitations)"))
                .accessibilityIdentifier(MacCalendarIdentifiers.invitationsButton)
                .macPopover(isPresented: $showsInvitations, width: 340) {
                    CalendarInvitations(model: models.makeInvitations()).frame(height: 420)
                }
            Button { board.create(on: nil, minutes: nil) } label: { Image(systemName: "plus") }
                .macHelp(Text("calendar.new", bundle: .module))
                .accessibilityIdentifier(MacCalendarIdentifiers.new)
            searchField.padding(.leading, 6)
        }
    }

    @ViewBuilder var badge: some View {
        if board.state.pendingInvitations > 0 {
            Text(verbatim: "\(board.state.pendingInvitations)")
                .font(.system(size: 9, weight: .bold))
                .foregroundStyle(.white)
                .padding(.horizontal, 3.5)
                .frame(minWidth: 14, minHeight: 14)
                .background(.red, in: .capsule)
                .offset(x: 1, y: 0)
                .allowsHitTesting(false)
                .accessibilityHidden(true)
        }
    }

    var searchField: some View {
        HStack(spacing: 5) {
            Image(systemName: "magnifyingglass").font(.system(size: 11)).foregroundStyle(.secondary)
            TextField(text: $query) { Text("calendar.search", bundle: .module) }
                .textFieldStyle(.plain)
                .font(MacTypography.body)
                .focused($isTyping)
                .onExitCommand { endSearch() }
                .accessibilityIdentifier(MacCalendarIdentifiers.search)
            if isSearching {
                Button { endSearch() } label: { Image(systemName: "xmark.circle.fill") }
                    .buttonStyle(.plain)
                    .font(.system(size: 11))
                    .foregroundStyle(.tertiary)
                    .macHelp(Text("details.close", bundle: .module))
            }
        }
        .padding(.horizontal, 7)
        .frame(width: 170, height: 25)
        .background(.primary.opacity(0.06), in: .rect(cornerRadius: MacMetrics.Radius.small))
        .onChange(of: isTyping) { _, isTyping in if isTyping { isSearching = true } }
    }
}

// MARK: - Commands
private extension MacCalendarScreen {

    var commands: [MacCommand] {
        let modes = CalendarBoard.Mode.allCases.map { mode in
            MacCommand("calendar.\(mode.rawValue)", title: mode.words, menu: .view, isOn: board.mode == mode) {
                board.show(mode)
            }
        }
        return [
            MacCommand(
                "calendar.new", title: String(localized: "calendar.newEvent", bundle: .module), menu: .page,
                shortcut: MacShortcut("n")
            ) { board.create(on: nil, minutes: nil) },
            MacCommand("calendar.search", title: words("calendar.search"), menu: .page, shortcut: MacShortcut("f")) {
                isTyping = true
            },
            MacCommand(
                "calendar.duplicate", title: words("calendar.menu.duplicate"), menu: .page, shortcut: MacShortcut("d"),
                isEnabled: board.selectedItem?.editable == true
            ) { board.selectedItem.map(board.duplicate) },
            MacCommand("calendar.today", title: words("calendar.today"), menu: .page) { board.goToday() },
            MacCommand("calendar.previous", title: words("calendar.previous"), menu: .page) { board.page(-1) },
            MacCommand("calendar.next", title: words("calendar.next"), menu: .page) { board.page(1) },
            MacCommand(
                "calendar.night", title: words("calendar.sleep.show"), menu: .page, isEnabled: board.night != nil
            ) { board.night.map(board.openSleep) }
        ] + modes + [
            MacCommand(
                "calendar.panel", title: words("calendar.calendars.show"), menu: .view,
                isOn: isNarrow ? isPanelOut : showsPanel
            ) { togglePanel() },
            MacCommand(
                "calendar.allDay", title: words("calendar.allDay.all"), menu: .view,
                isEnabled: board.mode == .day || board.mode == .week, isOn: board.isAllDayRowExpanded
            ) { board.timeline?.toggleStrip() },
            MacCommand(
                "calendar.taller", title: words("calendar.hours.taller"), menu: .view,
                shortcut: MacShortcut("+", [.command, .option])
            ) { board.setHourHeight(min(board.hourHeight * 1.2, TimelineMetrics.hourHeights.upperBound)) },
            MacCommand(
                "calendar.lower", title: words("calendar.hours.lower"), menu: .view,
                shortcut: MacShortcut("-", [.command, .option])
            ) { board.setHourHeight(max(board.hourHeight / 1.2, TimelineMetrics.hourHeights.lowerBound)) }
        ]
    }

    func words(_ key: String.LocalizationValue) -> String { String(localized: key, bundle: .module) }
}

/// What lies over the grid of a narrow page.
private struct CalendarFloating: ViewModifier {

    func body(content: Content) -> some View {
        content
            .background(Color(nsColor: CalendarPalette.page))
            .clipShape(.rect(cornerRadius: MacMetrics.Radius.small))
            .shadow(color: .black.opacity(0.22), radius: 14, y: 3)
            .padding(6)
    }
}
