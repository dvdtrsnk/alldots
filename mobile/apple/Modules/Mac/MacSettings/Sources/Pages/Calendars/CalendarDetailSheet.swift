import CoreKit
import MacKit
import SwiftUI

/// The name, the colour and the notifications of one calendar, and deleting it, which says first what goes with it. A
/// calendar of an account is renamed and recoloured in Alldots only and can go back to the provider's colour.
struct CalendarDetailSheet: View {

    // MARK: - Dependencies
    let calendar: CalendarRow
    @ObservedObject var store: CalendarListStore
    let sync: SyncStatusStore
    let told: ToldRefusals
    let send: (CalendarListAction) -> Void
    let close: () -> Void

    // MARK: - Body
    var body: some View {
        SettingsSheet(title: Text(verbatim: title)) {
            Section {
                name
                // The colour of the calendar of a shared project is the project's.
                if calendar.canRecolor {
                    LabeledContent { colors } label: { Text("calendars.detail.color", bundle: .module) }
                }
            } footer: {
                if let providerName = calendar.providerName {
                    Text(verbatim: providerName).font(MacTypography.caption).foregroundStyle(.secondary)
                }
            }
            Section {
                Toggle(isOn: Binding(
                    get: { calendar.notify },
                    set: { change(.setNotify(calendarId: calendar.id, notify: $0)) }
                )) {
                    SettingsLabel(
                        Text("calendars.detail.notify", bundle: .module), detail: Text(verbatim: calendar.hint)
                    )
                }
                .accessibilityIdentifier(MacSettingsIdentifiers.calendarNotify)
            }
        } buttons: {
            if calendar.canDelete {
                Button(role: .destructive) { send(.requestDelete(calendarId: calendar.id)) } label: {
                    Text("calendars.detail.delete", bundle: .module)
                }
                .accessibilityIdentifier(MacSettingsIdentifiers.calendarDelete)
            }
            Button(action: close) { Text("calendars.done", bundle: .module) }
                .keyboardShortcut(.defaultAction)
                .accessibilityIdentifier(MacSettingsIdentifiers.calendarDone)
        }
        .alert(
            Text(verbatim: SettingsWords.text("calendars.delete.title", calendar.name)),
            isPresented: Binding(
                get: { store.state.impact != nil },
                set: { if !$0, store.currentState.impact != nil { store.send(.cancelDelete) } }
            ),
            presenting: store.state.impact
        ) { _ in
            Button(role: .destructive) {
                send(.confirmDelete)
            } label: {
                Text("calendars.delete.confirm", bundle: .module)
            }
            Button(role: .cancel) {} label: { Text("calendars.delete.cancel", bundle: .module) }
        } message: {
            Text(verbatim: $0.words)
        }
        // The page cannot show them under this sheet.
        .settingsFailure("profile.failed.title", store.state.failedChange) { store.send(.dismissProblem) }
        .modifier(RefusalAlert(sync: sync, told: told))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacSettingsIdentifiers.calendarDetail)
    }

    private func change(_ change: CalendarListChange) { send(.change(change)) }

    // MARK: - Subviews
    private var title: String {
        calendar.canRename ? String(localized: "calendars.detail.editTitle", bundle: .module) : calendar.name
    }

    @ViewBuilder private var name: some View {
        if calendar.canRename {
            CommittedTextField("calendars.detail.name", stored: calendar.name) {
                change(.rename(calendarId: calendar.id, name: $0))
            }
            .accessibilityIdentifier(MacSettingsIdentifiers.calendarName)
        }
    }

    private var colors: some View {
        HStack(spacing: 1) {
            if calendar.group == .account, let remote = calendar.remoteColor {
                swatch(
                    remote, name: String(localized: "calendars.detail.remoteColor", bundle: .module),
                    isChosen: calendar.usesRemoteColor
                ) {
                    change(.useRemoteColor(calendarId: calendar.id))
                }
                .accessibilityIdentifier(MacSettingsIdentifiers.calendarRemoteColor)
                Divider().frame(height: 16).padding(.horizontal, 3)
            }
            ForEach(store.state.swatches) { swatch in
                self.swatch(
                    swatch.hex, name: swatch.name,
                    isChosen: !calendar.usesRemoteColor && swatch.hex.lowercased() == calendar.color.lowercased()
                ) {
                    change(.setColor(calendarId: calendar.id, color: swatch.hex))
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
