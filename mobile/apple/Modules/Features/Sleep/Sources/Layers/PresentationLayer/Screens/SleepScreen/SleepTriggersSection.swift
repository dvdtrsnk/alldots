import CoreKit
import DesignSystem
import SwiftUI

/// The Apple Shortcuts triggers of the overview: the saved triggers and the plus that adds one. Each opens the editor
/// sheet; saving or deleting there brings the list up to date.
struct SleepTriggersSection: View {

    // MARK: - State
    @State private var triggers: [SleepShortcutTrigger] = []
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
            Text("sleep.trigger.footer", bundle: .module)
        }
        .onAppear(perform: reload)
        .onChange(of: editing == nil) { reload() }
    }

    private func reload() {
        triggers = store.load().filter { $0.kind == .custom }
    }

    private func newTrigger() -> SleepShortcutTrigger? {
        guard let code = SleepTriggerPlan.newCode(
            avoiding: Set(triggers.map(\.code)),
            among: SleepShortcutFile.availableCodes
        ) else { return nil }
        return SleepShortcutTrigger(anchor: .alarm, offsetMinutes: -15, code: code)
    }
}

struct SleepTriggerEditing: Identifiable {

    let trigger: SleepShortcutTrigger
    let isNew: Bool

    var id: String { trigger.id }
}
