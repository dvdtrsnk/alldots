import CoreKit
import DesignSystem
import MacKit
import SwiftUI

typealias CalendarListStore = ScreenStore<CalendarListState, CalendarListAction, CalendarListEffect>

/// The calendars grouped by where they come from, those of an internet account under it, each shown or hidden with
/// its checkbox and with its settings behind a button.
struct CalendarsPage: View {

    // MARK: - Dependencies
    @StateObject private var store: CalendarListStore
    private let sync: SyncStatusStore
    private let told: ToldRefusals
    @Environment(\.macNavigator)
    private var navigator

    // MARK: - Init
    init(models: any ScreenModelFactory, sync: SyncStatusStore, told: ToldRefusals) {
        self.sync = sync
        self.told = told
        _store = StateObject(wrappedValue: ScreenStore(models.makeCalendarList()))
    }

    // MARK: - Body
    var body: some View {
        content
            .observing(store) { effect in
                switch effect {
                case .openSleep: navigator.open(.sleep())
                }
            }
            .sheet(isPresented: Binding(get: { detail != nil }, set: { if !$0 { closeDetail() } })) {
                if let detail {
                    CalendarDetailSheet(
                        calendar: detail, store: store, sync: sync, told: told, send: send, close: closeDetail
                    )
                }
            }
            .settingsFailure(
                "profile.failed.title", detail == nil ? store.state.failedChange : nil
            ) {
                store.send(.dismissProblem)
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(MacSettingsIdentifiers.calendars)
    }
}

// MARK: - Subviews
private extension CalendarsPage {

    @ViewBuilder var content: some View {
        switch store.state.phase {
        case .loading: MacStatusView(.loading)
        case .failure(let failure): MacStatusView(.failure(failure) { store.send(.retry) })
        case .content: list
        }
    }

    var list: some View {
        SettingsForm {
            group(rows(.own)) { Text("calendars.group.own", bundle: .module) }
            ForEach(store.state.accounts) { account in
                group(store.state.calendars.filter { $0.group == .account && $0.accountId == account.id }) {
                    CalendarAccountHeader(account: account)
                }
            }
            ForEach(store.state.spaces) { space in
                group(store.state.calendars.filter { $0.group == .space && $0.spaceId == space.id }) {
                    CalendarProjectHeader(name: space.name)
                }
            }
            group(rows(.system)) { Text("calendars.group.system", bundle: .module) }
            group(rows(.subscription)) { Text("calendars.group.subscription", bundle: .module) }
            Section {} footer: {
                VStack(alignment: .leading, spacing: 12) {
                    SettingsFooter("calendars.footer")
                    HStack {
                        toggleAll
                        Spacer()
                        Button(action: add) { Text("calendars.add", bundle: .module) }
                            .disabled(store.state.busy)
                            .accessibilityIdentifier(MacSettingsIdentifiers.calendarsAdd)
                    }
                }
            }
        }
    }

    @ViewBuilder
    func group(_ rows: [CalendarRow], @ViewBuilder title: () -> some View) -> some View {
        if !rows.isEmpty {
            Section {
                ForEach(rows) { CalendarSettingsRow(calendar: $0, store: store) { send(.change($0)) } }
            } header: {
                title()
            }
        }
    }

    var toggleAll: some View {
        let anyShown = store.state.calendars.contains { !$0.hidden }
        return Button { send(.setAllHidden(anyShown)) } label: {
            Text(anyShown ? "calendars.hideAll" : "calendars.showAll", bundle: .module)
        }
        .disabled(store.state.busy || store.state.calendars.isEmpty)
        .accessibilityIdentifier(MacSettingsIdentifiers.calendarsToggleAll)
    }

    func rows(_ group: CalendarGroup) -> [CalendarRow] { store.state.calendars.filter { $0.group == group } }

    /// Adds a calendar with a default name; the shared model opens its settings once it exists.
    func add() { send(.add(name: String(localized: "calendars.add.defaultName", bundle: .module))) }

    func closeDetail() { store.send(.closeDetail) }

    /// Sends a change. The shared model writes one after another and is busy until the last one is written.
    func send(_ action: CalendarListAction) { store.send(action, keepingWhile: \.busy) }

    /// The calendar whose settings are open.
    var detail: CalendarRow? {
        store.state.detailId.flatMap { id in store.state.calendars.first { $0.id == id } }
    }
}

/// The name of an internet account over its calendars, with its address and how its calendar sync is doing.
private struct CalendarAccountHeader: View {

    let account: CalendarAccountSection

    var body: some View {
        HStack(spacing: 8) {
            InternetAccountProviderBadge(provider: account.provider, size: 20)
            Text(verbatim: account.name ?? String(localized: "calendars.account.unnamed", bundle: .module))
            if let address = account.address, address != account.name {
                Text(verbatim: address).font(MacTypography.caption).foregroundStyle(.secondary)
            }
            Spacer(minLength: 0)
            if let status = account.status { InternetServiceStatusLabel(status: status) }
        }
        .lineLimit(1)
        .accessibilityElement(children: .combine)
    }
}

/// The name of a shared project over its calendar, with the mark of a shared one.
private struct CalendarProjectHeader: View {

    let name: String

    var body: some View {
        HStack(spacing: 4) {
            Text(verbatim: name).lineLimit(1)
            SharedProjectMark()
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: name + ", " + String(localized: "project.shared", bundle: .module)))
    }
}

/// One calendar: its checkbox shows or hides it, and the button opens its settings (the sleep plan for the sleep
/// calendar). A read-only calendar has a lock.
private struct CalendarSettingsRow: View {

    // MARK: - Dependencies
    let calendar: CalendarRow
    @ObservedObject var store: CalendarListStore
    let change: (CalendarListChange) -> Void

    // MARK: - Body
    var body: some View {
        HStack(spacing: 10) {
            Toggle(isOn: Binding { !calendar.hidden } set: { _ in change(.toggleHidden(calendarId: calendar.id)) }) {
                HStack(spacing: 10) {
                    SettingsLabel(
                        Text(verbatim: calendar.name).foregroundStyle(calendar.hidden ? .secondary : .primary),
                        detail: calendar.subtitle.map { Text(verbatim: $0) }
                    )
                    if calendar.readOnly {
                        Image(systemName: "lock.fill").imageScale(.small).foregroundStyle(.tertiary)
                            .macHelp(Text("calendars.readOnly", bundle: .module))
                    }
                    Spacer(minLength: 0)
                }
                .contentShape(.rect)
            }
            .toggleStyle(.checkbox)
            .tint(Color(macHex: calendar.color) ?? .accentColor)
            .accessibilityLabel(Text(verbatim: SettingsWords.text(
                calendar.hidden ? "calendars.toggle.show" : "calendars.toggle.hide", calendar.name
            )))
            .accessibilityAddTraits(calendar.hidden ? [] : .isSelected)
            .accessibilityIdentifier(MacSettingsIdentifiers.calendarTogglePrefix + calendar.id)
            Button { store.send(isSleep ? .openSleep : .openDetail(calendarId: calendar.id)) } label: {
                Image(systemName: isSleep ? "arrow.up.forward.square" : "info.circle")
                    .foregroundStyle(.secondary)
            }
            .macButton(.rowIcon)
            .macHelp(Text(verbatim: isSleep ? String(localized: "calendars.info.sleep", bundle: .module)
                    : SettingsWords.text("calendars.info.edit", calendar.name)))
            .accessibilityIdentifier(MacSettingsIdentifiers.calendarInfoPrefix + calendar.id)
        }
    }

    // MARK: - Subviews
    private var isSleep: Bool { calendar.systemKey == "sleep" }
}

// MARK: - Preview
#Preview {
    let models = ScriptedScreenModelFactory()
    models.calendarList = {
        ScriptedCalendarListScreenModel(state: CalendarListState(
            phase: .content,
            calendars: [
                CalendarRow(id: "work", name: "Práce", color: "#007AFF"),
                CalendarRow(id: "sleep", name: "Spánek", color: "#5856D6", group: .system, systemKey: "sleep"),
                CalendarRow(
                    id: "shared", name: "Rodina", color: "#16A765", hidden: true, group: .account, accountId: "m1",
                    readOnly: true
                ),
                CalendarRow(
                    id: "cottage", name: "Chata", color: "#FF9500", group: .space, canRename: false, canDelete: false,
                    spaceId: "s1", canRecolor: false
                )
            ],
            accounts: [CalendarAccountSection(id: "m1", name: "Gmail", provider: "gmail", status: .ok)],
            spaces: [CalendarSpaceSection(id: "s1", name: "Chata")]
        ))
    }
    return CalendarsPage(models: models, sync: ScreenStore(models.makeSyncStatus()), told: ToldRefusals())
        .frame(width: 600, height: 520)
}
