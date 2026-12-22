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
            .alert(
                Text(verbatim: SettingsWords.text("calendars.delete.title", deleted?.name ?? "")),
                isPresented: Binding(
                    get: { store.state.impact != nil },
                    set: { if !$0, store.currentState.impact != nil { store.send(.cancelDelete) } }
                ),
                presenting: store.state.impact
            ) { _ in
                Button(role: .destructive) { store.send(.confirmDelete) } label: {
                    Text("calendars.delete.confirm", bundle: .module)
                }
                Button(role: .cancel) {} label: { Text("calendars.delete.cancel", bundle: .module) }
            } message: {
                Text(verbatim: $0.words)
            }
            .settingsFailure(
                "profile.failed.title", store.state.problem ? Failed(kind: store.state.problemFailure) : nil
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
                ForEach(rows) { CalendarSettingsRow(calendar: $0, store: store) }
            } header: {
                title()
            }
        }
    }

    var toggleAll: some View {
        let anyShown = store.state.calendars.contains { !$0.hidden }
        return Button { store.send(.setAllHidden(anyShown)) } label: {
            Text(anyShown ? "calendars.hideAll" : "calendars.showAll", bundle: .module)
        }
        .disabled(store.state.busy || store.state.calendars.isEmpty)
        .accessibilityIdentifier(MacSettingsIdentifiers.calendarsToggleAll)
    }

    func rows(_ group: CalendarGroup) -> [CalendarRow] { store.state.calendars.filter { $0.group == group } }

    /// Adds a calendar with a default name; the shared model opens its settings once it exists.
    func add() { store.send(.add(name: String(localized: "calendars.add.defaultName", bundle: .module))) }

    var deleted: CalendarRow? {
        store.state.impact.flatMap { impact in store.state.calendars.first { $0.id == impact.calendarId } }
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

    // MARK: - Body
    var body: some View {
        HStack(spacing: 10) {
            Button { store.send(.change(.toggleHidden(calendarId: calendar.id))) } label: {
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
            .macPopover(
                isPresented: Binding(
                    get: { store.state.detailId == calendar.id },
                    set: { if !$0 { store.send(.closeDetail) } }
                ),
                edge: .trailing, width: 290
            ) {
                CalendarDetail(calendar: calendar, store: store)
            }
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

/// The name, the colour and the notifications of one calendar, and deleting it. A calendar of an account is renamed
/// and recoloured in Alldots only and can go back to the provider's colour.
private struct CalendarDetail: View {

    // MARK: - Dependencies
    let calendar: CalendarRow
    @ObservedObject var store: CalendarListStore

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            name
            colors
            VStack(alignment: .leading, spacing: 5) {
                Toggle(isOn: Binding(
                    get: { calendar.notify },
                    set: { store.send(.change(.setNotify(calendarId: calendar.id, notify: $0))) }
                )) {
                    Text("calendars.detail.notify", bundle: .module)
                }
                .accessibilityIdentifier(MacSettingsIdentifiers.calendarNotify)
                Text(verbatim: calendar.hint)
                    .font(MacTypography.caption)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if calendar.canDelete {
                Divider()
                Button(role: .destructive) { store.send(.requestDelete(calendarId: calendar.id)) } label: {
                    Text("calendars.detail.delete", bundle: .module)
                }
                .accessibilityIdentifier(MacSettingsIdentifiers.calendarDelete)
            }
        }
        .disabled(store.state.busy)
        .padding(14)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacSettingsIdentifiers.calendarDetail)
    }

    // MARK: - Subviews
    private var name: some View {
        VStack(alignment: .leading, spacing: 5) {
            if calendar.canRename {
                CommittedTextField("calendars.detail.name", stored: calendar.name) {
                    store.send(.change(.rename(calendarId: calendar.id, name: $0)))
                }
                .textFieldStyle(.roundedBorder)
                .accessibilityIdentifier(MacSettingsIdentifiers.calendarName)
            } else {
                Text(verbatim: calendar.name).font(MacTypography.bodyStrong)
            }
            if let providerName = calendar.providerName {
                Text(verbatim: providerName).font(MacTypography.caption).foregroundStyle(.secondary)
            }
        }
    }

    private var colors: some View {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 24), spacing: 8)], alignment: .leading, spacing: 8) {
            if calendar.group == .account, let remote = calendar.remoteColor {
                swatch(
                    remote, name: String(localized: "calendars.detail.remoteColor", bundle: .module),
                    isChosen: calendar.usesRemoteColor
                ) {
                    store.send(.change(.useRemoteColor(calendarId: calendar.id)))
                }
                .accessibilityIdentifier(MacSettingsIdentifiers.calendarRemoteColor)
            }
            ForEach(store.state.swatches) { swatch in
                self.swatch(
                    swatch.hex, name: swatch.name,
                    isChosen: !calendar.usesRemoteColor && swatch.hex.lowercased() == calendar.color.lowercased()
                ) {
                    store.send(.change(.setColor(calendarId: calendar.id, color: swatch.hex)))
                }
                .accessibilityIdentifier(MacSettingsIdentifiers.calendarColorPrefix + swatch.key)
            }
        }
    }

    private func swatch(
        _ hex: String, name: String, isChosen: Bool, choose: @escaping () -> Void
    ) -> some View {
        let color = Color(macHex: hex) ?? .accentColor
        return Button(action: choose) {
            Circle()
                .fill(color)
                .padding(4)
                .overlay { if isChosen { Circle().strokeBorder(color, lineWidth: 2) } }
                .frame(width: 24, height: 24)
                .contentShape(.circle)
        }
        .buttonStyle(.plain)
        .macHelp(Text(verbatim: name))
        .accessibilityAddTraits(isChosen ? .isSelected : [])
    }
}

// MARK: - Copy
extension CalendarRow {

    /// What fills a calendar Alldots keeps itself; nil for the others.
    var subtitle: String? {
        switch systemKey {
        case "tasks": String(localized: "calendars.sub.tasks", bundle: .module)
        case "birthdays": String(localized: "calendars.sub.birthdays", bundle: .module)
        case "sleep": String(localized: "calendars.sub.sleep", bundle: .module)
        case "holidaysCz": String(localized: "calendars.sub.holidaysCz", bundle: .module)
        default: nil
        }
    }

    /// The name the provider gives an account's calendar that was renamed here; nil when it was not.
    var providerName: String? {
        guard group == .account, let remoteName, remoteName != name else { return nil }
        return SettingsWords.text("calendars.detail.remoteName", remoteName)
    }

    /// What can be done with the calendar and what its notifications follow.
    var hint: String {
        switch (systemKey, group) {
        case ("tasks", _): String(localized: "calendars.detail.hint.tasks", bundle: .module)
        case ("birthdays", _): String(localized: "calendars.detail.hint.birthdays", bundle: .module)
        case (_, .subscription): String(localized: "calendars.detail.hint.subscription", bundle: .module)
        case (_, .account) where readOnly:
            String(localized: "calendars.detail.hint.accountReadOnly", bundle: .module)
        case (_, .account): String(localized: "calendars.detail.hint.account", bundle: .module)
        default: String(localized: "calendars.detail.hint.default", bundle: .module)
        }
    }
}

// MARK: - Swatch
private extension CalendarSwatch {

    var name: String {
        switch key {
        case "red": String(localized: "calendars.color.red", bundle: .module)
        case "orange": String(localized: "calendars.color.orange", bundle: .module)
        case "yellow": String(localized: "calendars.color.yellow", bundle: .module)
        case "green": String(localized: "calendars.color.green", bundle: .module)
        case "teal": String(localized: "calendars.color.teal", bundle: .module)
        case "blue": String(localized: "calendars.color.blue", bundle: .module)
        case "indigo": String(localized: "calendars.color.indigo", bundle: .module)
        case "purple": String(localized: "calendars.color.purple", bundle: .module)
        case "pink": String(localized: "calendars.color.pink", bundle: .module)
        case "brown": String(localized: "calendars.color.brown", bundle: .module)
        case "gray": String(localized: "calendars.color.gray", bundle: .module)
        default: key
        }
    }
}

// MARK: - Impact
extension CalendarImpact {

    /// What deleting the calendar deletes with it and whom it writes to.
    var words: String {
        if eventCount == 0 { return String(localized: "calendars.delete.empty", bundle: .module) }
        if cancellationCount == 0 { return SettingsWords.text("calendars.delete.events", eventCount) }
        return SettingsWords.text(
            "calendars.delete.cancellations", eventCount, recipientCount, cancellationCount
        )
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
