import CoreKit
import DesignSystem
import SwiftUI

/// The Apple Shortcuts triggers of this device with a switch each: a night's switch turns the shortcut off for that
/// night only, so a morning automation does not run when the person does not want it.
struct SleepNightTriggers: View {

    // MARK: - Dependencies
    let night: String
    let alarmRings: Bool

    // MARK: - State
    @State private var triggers: [SleepShortcutTrigger] = []
    @State private var skipped: Set<String> = []

    private let store = SleepTriggerStore.standard

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.small) {
            if !triggers.isEmpty {
                Text("sleep.night.triggers", bundle: .module)
                    .font(.headline)
                    .foregroundStyle(Theme.Colors.secondaryText)
                    .padding(.horizontal, Theme.Spacing.medium)
                    .padding(.top, Theme.Spacing.small)
                VStack(spacing: 0) {
                    ForEach(triggers) { trigger in
                        row(trigger)
                        if trigger.id != triggers.last?.id { Divider().padding(.leading, Theme.Spacing.medium) }
                    }
                }
                .background(Theme.Colors.card, in: RoundedRectangle(cornerRadius: 26, style: .continuous))
                Text("sleep.night.triggers.footer", bundle: .module)
                    .font(.footnote)
                    .foregroundStyle(Theme.Colors.secondaryText)
                    .padding(.horizontal, Theme.Spacing.medium)
            }
        }
        .onAppear(perform: reload)
        .onChange(of: night) { reload() }
    }

    // MARK: - Private
    private func row(_ trigger: SleepShortcutTrigger) -> some View {
        let rings = alarmRings || trigger.anchor != .alarm
        return Toggle(isOn: Binding(
            get: { rings && !skipped.contains(trigger.id) },
            set: { isOn in
                store.setSkipped(!isOn, id: trigger.id, night: night)
                skipped = store.skips()[night] ?? []
            }
        )) {
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: SleepTriggerText.shortcutName(of: trigger))
                Text(verbatim: trigger.code)
                    .font(.footnote.monospaced())
                    .foregroundStyle(Theme.Colors.secondaryText)
            }
        }
        .disabled(!rings)
        .padding(Theme.Spacing.medium)
        .accessibilityIdentifier(SleepIdentifiers.nightTriggerPrefix + trigger.code)
    }

    private func reload() {
        triggers = store.load()
        skipped = store.skips()[night] ?? []
    }
}
