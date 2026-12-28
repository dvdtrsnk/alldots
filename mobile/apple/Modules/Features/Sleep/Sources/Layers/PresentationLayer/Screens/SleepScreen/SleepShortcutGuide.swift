import CoreKit
import DesignSystem
import SwiftUI

/// What the person does in Shortcuts, shown over the editor before the shortcut is added: the shortcut arrives with
/// its trigger switched off and empty of actions, so the steps and the reason are told first. The button needs a hold,
/// so the steps are not skipped by a tap.
struct SleepShortcutGuide: View {

    private static let holdSeconds = 0.9

    // MARK: - Dependencies
    let trigger: SleepShortcutTrigger

    // MARK: - State
    @State private var progress = 0.0
    @State private var tappedOnly = false
    @State private var pressedAt: Date?
    @Environment(\.dismiss)
    private var dismiss
    @Environment(\.openURL)
    private var openURL

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            Text("sleep.trigger.guide.title", bundle: .module)
                .font(.largeTitle.bold())
            Text(String(
                format: String(
                    localized: trigger.kind == .sleepModeOn
                        ? "sleep.mode.guide.intro %@"
                        : "sleep.trigger.guide.intro %@",
                    bundle: .module
                ),
                locale: .current,
                SleepTriggerText.line(of: trigger)
            ))
            .foregroundStyle(.secondary)
            VStack(alignment: .leading, spacing: 18) {
                step(1, "sleep.trigger.guide.step.add", detail: String(
                    format: String(localized: "sleep.trigger.guide.step.add.detail %@", bundle: .module),
                    locale: .current,
                    SleepShortcutFile.name(of: trigger)
                ))
                if trigger.kind == .sleepModeOn {
                    step(2, "sleep.trigger.guide.step.on", detail: String(
                        localized: "sleep.mode.guide.step.on.detail", bundle: .module
                    ))
                } else {
                    step(2, "sleep.trigger.guide.step.on", detail: String(
                        localized: "sleep.trigger.guide.step.on.detail", bundle: .module
                    ))
                    step(3, "sleep.trigger.guide.step.actions", detail: String(
                        localized: "sleep.trigger.guide.step.actions.detail", bundle: .module
                    ))
                }
            }
            Text(String(
                format: String(localized: "sleep.trigger.guide.code %@", bundle: .module),
                locale: .current,
                trigger.code
            ))
            .font(.footnote)
            .foregroundStyle(.secondary)
            Spacer(minLength: 0)
            holdButton
            Button { dismiss() } label: {
                Text("sleep.trigger.guide.done", bundle: .module).frame(maxWidth: .infinity)
            }
            .controlSize(.large)
            .accessibilityIdentifier(SleepIdentifiers.triggerGuideDone)
        }
        .padding(24)
        .frame(maxWidth: .infinity, alignment: .leading)
        .interactiveDismissDisabled()
        .accessibilityIdentifier(SleepIdentifiers.triggerGuide)
    }

    // MARK: - Private
    private func step(_ number: Int, _ title: LocalizedStringKey, detail: String) -> some View {
        HStack(alignment: .top, spacing: 14) {
            Text(verbatim: "\(number)")
                .font(.headline)
                .foregroundStyle(.white)
                .frame(width: 30, height: 30)
                .background(Circle().fill(.tint))
            VStack(alignment: .leading, spacing: 3) {
                Text(title, bundle: .module).font(.headline)
                Text(verbatim: detail).font(.subheadline).foregroundStyle(.secondary)
            }
        }
    }

    private var holdButton: some View {
        ZStack {
            Capsule().fill(.tint.opacity(0.25))
            GeometryReader { proxy in
                Capsule().fill(.tint).frame(width: proxy.size.width * progress)
            }
            .clipShape(Capsule())
            Group {
                if tappedOnly {
                    Text("sleep.trigger.guide.hold.again", bundle: .module)
                } else {
                    Text("sleep.trigger.guide.hold", bundle: .module)
                }
            }
            .font(.headline)
            .foregroundStyle(progress > 0.5 ? Color.white : Color.accentColor)
        }
        .frame(height: 54)
        .contentShape(Capsule())
        .onLongPressGesture(minimumDuration: Self.holdSeconds, maximumDistance: 60) {
            progress = 0
            tappedOnly = false
            openShortcuts()
        } onPressingChanged: { pressing in
            if pressing {
                pressedAt = Date()
                withAnimation(.linear(duration: Self.holdSeconds)) { progress = 1 }
            } else {
                tappedOnly = pressedAt.map { Date().timeIntervalSince($0) < Self.holdSeconds } ?? false
                pressedAt = nil
                withAnimation(.easeOut(duration: 0.2)) { progress = 0 }
            }
        }
        .accessibilityAddTraits(.isButton)
        .accessibilityAction(named: Text("sleep.trigger.guide.hold", bundle: .module), openShortcuts)
        .accessibilityIdentifier(SleepIdentifiers.triggerGuideHold)
    }

    private func openShortcuts() {
        if let file = SleepShortcutFile.staged(for: trigger) { ShortcutImporter.open(file, using: openURL) }
    }
}
