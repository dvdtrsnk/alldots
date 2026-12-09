import CoreKit
import DesignSystem
import SwiftUI

/// The Sleep Focus of the overview: turning it on at bedtime, by a trigger whose shortcut is bundled, and off when the
/// alarm stops, by a bundled shortcut the app opens by name. The trigger opens the editor sheet, which belongs to the
/// sleep sheet like the other triggers'.
struct SleepModeSection: View {

    // MARK: - State
    @State private var onTrigger: SleepShortcutTrigger?
    @State private var turnsOffOnStop = SleepModeOff.standard.isEnabled
    @Binding var editing: SleepTriggerEditing?

    private let store = SleepTriggerStore.standard

    // MARK: - Body
    var body: some View {
        Section {
            onRow
            Toggle(isOn: $turnsOffOnStop) {
                SleepRow(
                    symbol: "moon.zzz.fill",
                    tint: .indigo,
                    title: Text("sleep.mode.off.title", bundle: .module),
                    subtitle: Text("sleep.mode.off.subtitle", bundle: .module)
                )
            }
            .accessibilityIdentifier(SleepIdentifiers.modeOff)
            if turnsOffOnStop {
                Button(action: addOffShortcut) {
                    Label { Text("sleep.mode.off.add", bundle: .module) } icon: {
                        Image(systemName: "square.2.layers.3d")
                    }
                }
                .listRowButton()
                .accessibilityIdentifier(SleepIdentifiers.modeOffShortcut)
            }
        } header: {
            Text("sleep.mode.header", bundle: .module)
        } footer: {
            Text("sleep.mode.footer", bundle: .module)
        }
        .onAppear(perform: reload)
        .onChange(of: editing == nil) { reload() }
        .onChange(of: turnsOffOnStop) { SleepModeOff.standard.isEnabled = turnsOffOnStop }
    }

    // MARK: - Private
    @ViewBuilder private var onRow: some View {
        if let trigger = onTrigger {
            Button { editing = SleepTriggerEditing(trigger: trigger, isNew: false) } label: {
                SleepNavigationRow(row: SleepRow(
                    symbol: "moon.fill",
                    tint: .indigo,
                    title: Text("sleep.mode.on.title", bundle: .module),
                    subtitle: Text(verbatim: SleepTriggerText.line(of: trigger))
                ))
            }
            .listRowButton()
            .accessibilityIdentifier(SleepIdentifiers.modeOn)
            .swipeActions(edge: .trailing) {
                Button(role: .destructive) {
                    store.remove(id: trigger.id)
                    reload()
                } label: {
                    Label { Text("sleep.trigger.delete", bundle: .module) } icon: { Image(systemName: "trash") }
                }
                .tint(.red)
            }
        } else {
            Button { editing = SleepTriggerEditing(trigger: .sleepModeOn(), isNew: true) } label: {
                Label { Text("sleep.mode.on.add", bundle: .module) } icon: { Image(systemName: "moon.fill") }
            }
            .listRowButton()
            .accessibilityIdentifier(SleepIdentifiers.modeOn)
        }
    }

    private func reload() {
        onTrigger = store.load().first { $0.kind == .sleepModeOn }
    }

    private func addOffShortcut() {
        if let file = SleepShortcutFile.stagedSleepModeOff() { ShortcutImporter.open(file) }
    }
}
