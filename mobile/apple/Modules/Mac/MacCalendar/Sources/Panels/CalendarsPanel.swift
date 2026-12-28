import CoreKit
import DesignSystem
import MacKit
import SwiftUI

typealias CalendarListStore = ScreenStore<CalendarListState, CalendarListAction, CalendarListEffect>

extension CalendarListStore {

    /// Sends a change, which goes on when the page closes before it is written.
    func write(_ action: CalendarListAction) { send(action, keepingWhile: \.busy) }
}

/// The calendars at the leading edge by where they come from, each shown or hidden with its checkbox, and under them
/// the small month to jump to a day.
struct CalendarsPanel: View {

    // MARK: - Dependencies
    @ObservedObject var store: CalendarListStore
    @ObservedObject var board: CalendarBoard
    /// The day view has the small month at its other side.
    let showsMonth: Bool

    static let width: CGFloat = 216

    // MARK: - Body
    var body: some View {
        VStack(spacing: 0) {
            content
            if showsMonth {
                CalendarLine()
                CalendarMiniMonth(day: board.day, today: board.today) { board.reveal($0) }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 10)
            }
        }
        .frame(width: Self.width)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacCalendarIdentifiers.panel)
    }

    @ViewBuilder private var content: some View {
        switch store.state.phase {
        case .loading: MacStatusView(.loading)
        case .failure(let failure): MacStatusView(.failure(failure) { store.send(.retry) })
        case .content: list
        }
    }

    private var list: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                section(rows(.own)) { Text("calendars.group.own", bundle: .module) }
                ForEach(store.state.accounts) { account in
                    section(store.state.calendars.filter { $0.group == .account && $0.accountId == account.id }) {
                        CalendarAccountTitle(account: account)
                    }
                }
                ForEach(store.state.spaces) { space in
                    section(store.state.calendars.filter { $0.group == .space && $0.spaceId == space.id }) {
                        CalendarProjectName(name: space.name, isShared: true)
                    }
                }
                section(rows(.system)) { Text("calendars.group.system", bundle: .module) }
                section(rows(.subscription)) { Text("calendars.group.subscription", bundle: .module) }
                Button { add() } label: {
                    Label { Text("calendars.add", bundle: .module) } icon: { Image(systemName: "plus") }
                }
                .macButton(.quiet)
                .disabled(store.state.busy)
                .accessibilityIdentifier(MacCalendarIdentifiers.addCalendar)
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 10)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .contextMenu { listMenu }
    }

    @ViewBuilder private var listMenu: some View {
        Button { store.write(.setAllHidden(false)) } label: { Text("calendars.showAll", bundle: .module) }
        Button { store.write(.setAllHidden(true)) } label: { Text("calendars.hideAll", bundle: .module) }
        Divider()
        Button { add() } label: { Text("calendars.add", bundle: .module) }
        Button { store.send(.refresh) } label: { Text("calendars.refresh", bundle: .module) }
    }

    private func rows(_ group: CalendarGroup) -> [CalendarRow] {
        store.state.calendars.filter { $0.group == group }
    }

    @ViewBuilder
    private func section(_ rows: [CalendarRow], @ViewBuilder title: () -> some View) -> some View {
        if !rows.isEmpty {
            VStack(alignment: .leading, spacing: 0) {
                title()
                    .font(MacTypography.groupHeader)
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 6)
                    .padding(.bottom, 3)
                ForEach(rows) { CalendarPanelRow(calendar: $0, store: store) }
            }
        }
    }

    /// The shared layer opens the settings of the new calendar once it exists.
    private func add() {
        store.write(.add(name: String(localized: "calendars.add.defaultName", bundle: .module)))
    }
}

/// The name of an internet account over its calendars, and what is wrong with its sync, if anything.
private struct CalendarAccountTitle: View {

    let account: CalendarAccountSection

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(verbatim: account.name ?? String(localized: "calendars.account.unnamed", bundle: .module))
                .lineLimit(1)
            if let status = account.status, let words = status.calendarWords {
                Text(verbatim: words)
                    .font(MacTypography.caption)
                    .foregroundStyle(status.needsCalendarAttention ? Theme.Colors.destructive : .secondary)
            }
        }
        .help([account.name, account.address].compactMap { $0 }.joined(separator: "\n"))
    }
}

/// One calendar: a click shows or hides it; its settings are behind the button that shows under the pointer and in
/// the menu.
struct CalendarPanelRow: View {

    // MARK: - Dependencies
    let calendar: CalendarRow
    @ObservedObject var store: CalendarListStore
    @State private var isHovering = false

    // MARK: - Body
    var body: some View {
        HStack(spacing: 7) {
            Button { toggle() } label: {
                HStack(spacing: 7) {
                    checkbox
                    Text(verbatim: calendar.name)
                        .foregroundStyle(calendar.hidden ? .secondary : .primary)
                        .lineLimit(1)
                    if calendar.readOnly {
                        Image(systemName: "lock.fill").font(.system(size: 8.5)).foregroundStyle(.tertiary)
                            .accessibilityLabel(Text("calendars.readOnly", bundle: .module))
                    }
                    Spacer(minLength: 0)
                }
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(Text(verbatim: CalendarItem.words(
                calendar.hidden ? "calendars.toggle.show" : "calendars.toggle.hide", calendar.name
            )))
            .accessibilityAddTraits(calendar.hidden ? [] : .isSelected)
            .accessibilityIdentifier(MacCalendarIdentifiers.calendar(calendar.id))
            if isHovering || isEditing {
                Button { edit() } label: { Image(systemName: "ellipsis") }
                    .buttonStyle(.plain)
                    .foregroundStyle(.secondary)
                    .macHelp(Text(verbatim: editWords))
                    .accessibilityIdentifier(MacCalendarIdentifiers.calendarSettings(calendar.id))
            }
        }
        .font(MacTypography.body)
        .padding(.horizontal, 6)
        .frame(height: 24)
        .macRow()
        .macHover($isHovering)
        .help(calendar.subtitleWords.map { "\(calendar.name)\n\($0)" } ?? calendar.name)
        .contextMenu { menu }
        .macPopover(
            isPresented: Binding(get: { isEditing }, set: { if !$0 { store.send(.closeDetail) } }), edge: .trailing,
            width: 270
        ) {
            CalendarSettingsView(calendar: calendar, store: store)
        }
    }

    private var isEditing: Bool { store.state.detailId == calendar.id }

    private var checkbox: some View {
        RoundedRectangle(cornerRadius: 3.5)
            .fill(calendar.hidden ? Color.clear : Color(calendar: calendar.color))
            .strokeBorder(Color(calendar: calendar.color), lineWidth: 1.5)
            .frame(width: 13, height: 13)
            .overlay {
                if !calendar.hidden {
                    Image(systemName: "checkmark").font(.system(size: 8, weight: .black)).foregroundStyle(.white)
                }
            }
    }

    private var editWords: String {
        calendar.systemKey == "sleep" ? String(localized: "calendars.info.sleep", bundle: .module)
            : CalendarItem.words("calendars.info.edit", calendar.name)
    }

    private func toggle() { store.write(.change(.toggleHidden(calendarId: calendar.id))) }

    private func edit() {
        store.send(calendar.systemKey == "sleep" ? .openSleep : .openDetail(calendarId: calendar.id))
    }

    @ViewBuilder private var menu: some View {
        Button { toggle() } label: {
            Text(calendar.hidden ? "calendars.menu.show" : "calendars.menu.hide", bundle: .module)
        }
        Button { store.write(.showOnly(calendarId: calendar.id)) } label: {
            Text("calendars.menu.showOnly", bundle: .module)
        }
        Button { store.write(.setAllHidden(false)) } label: { Text("calendars.showAll", bundle: .module) }
        Divider()
        Button { edit() } label: { Text(verbatim: editWords) }
        if calendar.canDelete {
            Button(role: .destructive) { store.send(.requestDelete(calendarId: calendar.id)) } label: {
                Text("calendars.detail.delete", bundle: .module)
            }
        }
    }
}

/// The name, the colour and the notifications of one calendar, and deleting it.
struct CalendarSettingsView: View {

    // MARK: - Dependencies
    let calendar: CalendarRow
    @ObservedObject var store: CalendarListStore
    @State private var name: CalendarNameDraft
    @FocusState private var isNaming: Bool

    // MARK: - Init
    init(calendar: CalendarRow, store: CalendarListStore) {
        self.calendar = calendar
        self.store = store
        _name = State(initialValue: CalendarNameDraft(calendar.name))
    }

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if calendar.canRename {
                TextField(text: $name.text) { Text("calendars.detail.namePrompt", bundle: .module) }
                    .textFieldStyle(.roundedBorder)
                    .focused($isNaming)
                    .onSubmit(commit)
                    .accessibilityIdentifier(MacCalendarIdentifiers.calendarName)
            } else {
                Text(verbatim: calendar.name).font(MacTypography.bodyStrong)
            }
            if let words = calendar.providerWords {
                Text(verbatim: words).font(MacTypography.caption).foregroundStyle(.secondary)
            }
            if calendar.canRecolor { colors }
            VStack(alignment: .leading, spacing: 4) {
                Toggle(isOn: Binding(
                    get: { calendar.notify },
                    set: { store.write(.change(.setNotify(calendarId: calendar.id, notify: $0))) }
                )) {
                    Text("calendars.detail.notify", bundle: .module)
                }
                .accessibilityIdentifier(MacCalendarIdentifiers.calendarNotify)
                Text(verbatim: calendar.hintWords)
                    .font(MacTypography.caption)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if calendar.canDelete {
                Divider()
                Button(role: .destructive) { store.send(.requestDelete(calendarId: calendar.id)) } label: {
                    Text("calendars.detail.delete", bundle: .module)
                }
                .accessibilityIdentifier(MacCalendarIdentifiers.calendarDelete)
            }
        }
        .disabled(store.state.busy)
        .padding(14)
        .onChange(of: isNaming) { _, isFocused in if !isFocused { commit() } }
        .onDisappear(perform: commit)
        .onChange(of: calendar.name) { _, stored in name.follow(stored) }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacCalendarIdentifiers.calendarDetail)
    }

    private var colors: some View {
        LazyVGrid(
            columns: Array(repeating: GridItem(.fixed(24), spacing: 8), count: 7), alignment: .leading, spacing: 8
        ) {
            if calendar.group == .account, let remote = calendar.remoteColor {
                swatch(
                    remote, name: String(localized: "calendars.detail.remoteColor", bundle: .module),
                    isChosen: calendar.usesRemoteColor
                ) {
                    store.write(.change(.useRemoteColor(calendarId: calendar.id)))
                }
            }
            ForEach(store.state.swatches) { color in
                swatch(
                    color.hex, name: color.words,
                    isChosen: !calendar.usesRemoteColor && color.hex.lowercased() == calendar.color.lowercased()
                ) {
                    store.write(.change(.setColor(calendarId: calendar.id, color: color.hex)))
                }
            }
        }
    }

    private func swatch(_ hex: String, name: String, isChosen: Bool, choose: @escaping () -> Void) -> some View {
        Button(action: choose) {
            Circle()
                .fill(Color(calendar: hex))
                .frame(width: 18, height: 18)
                .padding(3)
                .overlay { if isChosen { Circle().strokeBorder(Color(calendar: hex), lineWidth: 1.5) } }
                .contentShape(.circle)
        }
        .buttonStyle(.plain)
        .macHelp(Text(verbatim: name))
        .accessibilityAddTraits(isChosen ? .isSelected : [])
    }

    /// Writes a changed name; an emptied one is no name, so the stored one comes back.
    private func commit() {
        guard calendar.canRename, let change = name.change else {
            name = CalendarNameDraft(calendar.name)
            return
        }
        store.write(.change(.rename(calendarId: calendar.id, name: change)))
    }
}
