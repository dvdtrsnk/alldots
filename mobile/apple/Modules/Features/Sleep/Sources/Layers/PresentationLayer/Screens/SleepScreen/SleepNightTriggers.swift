import CoreKit
import DesignSystem
import SwiftUI

/// The Apple Shortcuts triggers the person set up with a switch each: a night's switch turns the shortcut off for that
/// night only, so a morning automation does not run when the person does not want it. The switches show the shared
/// state, which writes a change to the server at once.
struct SleepNightTriggers: View {

    // MARK: - Dependencies
    let triggers: [SleepShortcutTrigger]
    let skipped: Set<String>
    let alarmRings: Bool
    let send: (SleepAction) -> Void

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
    }

    // MARK: - Private
    private func row(_ trigger: SleepShortcutTrigger) -> some View {
        let rings = alarmRings || trigger.anchor != .alarm
        return Toggle(isOn: SleepBindings.isOn(rings && !skipped.contains(trigger.id)) { isOn in
            send(.triggers(.setSkipped(id: trigger.id, skipped: !isOn)))
        }) {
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
}
