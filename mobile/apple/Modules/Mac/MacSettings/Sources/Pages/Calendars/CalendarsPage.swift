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
    @Environment(\.macNavigator)
    private var navigator
    /// The changes made while another one is being written, which the shared model takes one at a time.
    @State private var waiting: [CalendarListChange] = []
    /// The calendar whose settings are open, as the list last had it. Only the person closes them: the shared model
    /// forgets a new calendar once the server gives it an id of its own.
    @State private var detail: CalendarRow?
    /// The calendars there were when the person added one.
    @State private var beforeAdding: Set<String>?

    // MARK: - Init
    init(models: any ScreenModelFactory) {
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
            .onChange(of: store.state.busy) { _, isBusy in
                if !isBusy, !waiting.isEmpty { store.write(.change(waiting.removeFirst())) }
            }
            .onChange(of: opened, initial: true) { _, opened in if let opened { detail = opened } }
            .sheet(isPresented: Binding(get: { detail != nil }, set: { if !$0 { closeDetail() } })) {
                if let detail {
                    CalendarDetailSheet(calendar: detail, store: store, change: change, close: closeDetail)
                }
            }
            .settingsFailure(
                "profile.failed.title", store.state.problem ? Failed(kind: store.state.problemFailure) : nil
            ) {
                store.send(.dismissProblem)
            }
            .onDisappear(perform: writeRest)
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
                ForEach(rows) { CalendarSettingsRow(calendar: $0, store: store, change: change) }
            } header: {
                title()
            }
        }
    }

    var toggleAll: some View {
        let anyShown = store.state.calendars.contains { !$0.hidden }
        return Button { store.write(.setAllHidden(anyShown)) } label: {
            Text(anyShown ? "calendars.hideAll" : "calendars.showAll", bundle: .module)
        }
        .disabled(store.state.busy || store.state.calendars.isEmpty)
        .accessibilityIdentifier(MacSettingsIdentifiers.calendarsToggleAll)
    }

    func rows(_ group: CalendarGroup) -> [CalendarRow] { store.state.calendars.filter { $0.group == group } }

    /// Adds a calendar with a default name; the shared model opens its settings once it exists.
    func add() {
        beforeAdding = Set(store.state.calendars.map(\.id))
        store.write(.add(name: String(localized: "calendars.add.defaultName", bundle: .module)))
    }

    /// Writes the changes that still wait when the page goes, each once the model is done with the one before.
    func writeRest() {
        let rest = waiting
        guard !rest.isEmpty else { return }
        Task { [store] in
            for change in rest {
                for _ in 0..<100 where store.currentState.busy { try? await Task.sleep(for: .milliseconds(50)) }
                store.write(.change(change))
            }
        }
    }

    func closeDetail() {
        detail = nil
        beforeAdding = nil
        store.send(.closeDetail)
    }

    func change(_ change: CalendarListChange) {
        if store.currentState.busy { waiting.append(change) } else { store.write(.change(change)) }
    }

    /// The row whose settings to show; nil while the list lacks it.
    var opened: CalendarRow? {
        CalendarRow.opened(
            store.state.detailId ?? detail?.id, in: store.state.calendars, beforeAdding: beforeAdding
        )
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
            Button { change(.toggleHidden(calendarId: calendar.id)) } label: {
                HStack(spacing: 10) {
                    checkbox
                    SettingsLabel(
                        Text(verbatim: calendar.name).foregroundStyle(calendar.hidden ? .secondary : .primary),
                        detail: calendar.subtitle.map { Text(verbatim: $0) }
                    )
                    if calendar.readOnly {
                        Image(systemName: "lock.fill").font(.system(size: 9)).foregroundStyle(.tertiary)
                            .macHelp(Text("calendars.readOnly", bundle: .module))
                    }
                    Spacer(minLength: 0)
                }
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(Text(verbatim: SettingsWords.text(
                calendar.hidden ? "calendars.toggle.show" : "calendars.toggle.hide", calendar.name
            )))
            .accessibilityAddTraits(calendar.hidden ? [] : .isSelected)
            .accessibilityIdentifier(MacSettingsIdentifiers.calendarTogglePrefix + calendar.id)
            Button { store.send(isSleep ? .openSleep : .openDetail(calendarId: calendar.id)) } label: {
                Image(systemName: isSleep ? "arrow.up.forward.square" : "info.circle").font(.system(size: 14))
                    .foregroundStyle(.secondary)
            }
            .buttonStyle(.plain)
            .macHelp(Text(verbatim: isSleep ? String(localized: "calendars.info.sleep", bundle: .module)
                    : SettingsWords.text("calendars.info.edit", calendar.name)))
            .accessibilityIdentifier(MacSettingsIdentifiers.calendarInfoPrefix + calendar.id)
        }
    }

    // MARK: - Subviews
    private var isSleep: Bool { calendar.systemKey == "sleep" }

    private var checkbox: some View {
        let color = Color(macHex: calendar.color) ?? .accentColor
        return RoundedRectangle(cornerRadius: 4)
            .fill(calendar.hidden ? .clear : color)
            .strokeBorder(color, lineWidth: 1.5)
            .frame(width: 15, height: 15)
            .overlay {
                if !calendar.hidden {
                    Image(systemName: "checkmark").font(.system(size: 9, weight: .black)).foregroundStyle(.white)
                }
            }
    }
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
                )
            ],
            accounts: [CalendarAccountSection(id: "m1", name: "Gmail", provider: "gmail", status: .ok)]
        ))
    }
    return CalendarsPage(models: models).frame(width: 600, height: 520)
}
