import CoreKit
import DesignSystem
import SwiftUI

/// The Apple Shortcuts section of the overview: the saved triggers and the plus that adds one, then the Sleep Focus,
/// turned on at bedtime by a trigger whose shortcut is bundled and off when the alarm stops by a bundled shortcut the
/// app opens by name. Each trigger opens the editor sheet; saving or deleting there brings the list up to date.
struct SleepTriggersSection: View {

    // MARK: - State
    @State private var triggers: [SleepShortcutTrigger] = []
    @State private var onTrigger: SleepShortcutTrigger?
    @State private var turnsOffOnStop = SleepModeOff.standard.isEnabled
    /// The trigger the editor sheet shows; the sheet itself belongs to the sleep sheet, which a sheet opened from a
    /// row of this form would close.
    @Binding var editing: SleepTriggerEditing?

    private let store = SleepTriggerStore.standard

    // MARK: - Body
    var body: some View {
        Section {
            ForEach(triggers) { trigger in
                Button { editing = SleepTriggerEditing(trigger: trigger, isNew: false) } label: {
                    SleepNavigationRow(row: SleepRow(
                        symbol: "bolt.fill",
                        tint: .yellow,
                        title: Text(verbatim: SleepTriggerText.line(of: trigger)),
                        subtitle: Text(verbatim: trigger.code)
                    ))
                }
                .listRowButton()
                .accessibilityIdentifier(SleepIdentifiers.triggerPrefix + trigger.code)
                .swipeActions(edge: .trailing) {
                    Button(role: .destructive) {
                        store.remove(id: trigger.id)
                        reload()
                    } label: {
                        Label { Text("sleep.trigger.delete", bundle: .module) } icon: { Image(systemName: "trash") }
                    }
                    .tint(.red)
                }
            }
            modeRows
            Button {
                if let trigger = newTrigger() { editing = SleepTriggerEditing(trigger: trigger, isNew: true) }
            } label: {
                Label { Text("sleep.trigger.add", bundle: .module) } icon: { Image(systemName: "plus.circle.fill") }
            }
            .listRowButton()
            .disabled(newTrigger() == nil)
            .accessibilityIdentifier(SleepIdentifiers.triggerAdd)
        } header: {
            Text("sleep.trigger.header", bundle: .module)
        } footer: {
            VStack(alignment: .leading, spacing: 8) {
                Text("sleep.trigger.footer", bundle: .module)
                Text("sleep.mode.footer", bundle: .module)
            }
        }
        .onAppear(perform: reload)
        .onChange(of: editing == nil) { reload() }
        .onChange(of: turnsOffOnStop) { SleepModeOff.standard.isEnabled = turnsOffOnStop }
    }

    private func reload() {
        let saved = store.load()
        triggers = saved.filter { $0.kind == .custom }
        onTrigger = saved.first { $0.kind == .sleepModeOn }
    }

    private func addOffShortcut() {
        if let file = SleepShortcutFile.stagedSleepModeOff() { ShortcutImporter.open(file) }
    }

    private func newTrigger() -> SleepShortcutTrigger? {
        guard let code = SleepTriggerPlan.newCode(
            avoiding: Set(triggers.map(\.code)),
            among: SleepShortcutFile.availableCodes
        ) else { return nil }
        return SleepShortcutTrigger(anchor: .alarm, offsetMinutes: -15, code: code)
    }
}

// MARK: - Sleep mode rows
private extension SleepTriggersSection {

    @ViewBuilder var modeRows: some View {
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
    }

    @ViewBuilder var onRow: some View {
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
}

struct SleepTriggerEditing: Identifiable {

    let trigger: SleepShortcutTrigger
    let isNew: Bool

    var id: String { trigger.id }
}
