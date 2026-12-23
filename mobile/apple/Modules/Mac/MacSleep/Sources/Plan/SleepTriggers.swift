import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The triggers of Apple Shortcuts: a notification with a code before or after bedtime or the alarm, which a shortcut
/// on the iPhone reacts to, and the Sleep Focus, on at bedtime and off when the alarm stops.
struct SleepTriggers: View {

    // MARK: - Dependencies
    @ObservedObject var store: SleepStore

    // MARK: - State
    /// The trigger whose popover is open.
    @State private var editing: SleepTriggerEditing?

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                SleepHeader("sleep.trigger.header")
                Spacer()
                addButton
            }
            SleepGroup(footer: "sleep.phone.shortcuts") {
                ForEach(triggers.custom) { trigger in
                    row(trigger, symbol: "bolt.fill", tint: .yellow, title: SleepTriggerText.line(of: trigger))
                        .accessibilityIdentifier(MacSleepIdentifiers.triggerPrefix + trigger.code)
                }
                focusOn
                focusOff
            }
        }
    }
}

// MARK: - Subviews
private extension SleepTriggers {

    var triggers: [SleepShortcutTrigger] { store.state.shortcutTriggers }

    var addButton: some View {
        let trigger = newTrigger
        return Button { editing = trigger.map { SleepTriggerEditing(trigger: $0, isNew: true) } } label: {
            Label { Text("sleep.trigger.add", bundle: .module) } icon: { Image(systemName: "plus") }
        }
        .buttonStyle(.macQuiet)
        .disabled(trigger == nil)
        .help(Text("sleep.trigger.footer", bundle: .module))
        .accessibilityIdentifier(MacSleepIdentifiers.triggerAdd)
        .macPopover(item: edited { $0.isNew && $0.trigger.kind == .custom }, width: 300) { editor($0) }
    }

    var focusOn: some View {
        Group {
            if let trigger = triggers.sleepModeOn {
                row(
                    trigger, symbol: "moon.fill", tint: .indigo,
                    title: String(localized: "sleep.mode.on.title", bundle: .module),
                    subtitle: SleepTriggerText.line(of: trigger)
                )
            } else {
                SleepRow(symbol: "moon.fill", tint: .indigo, title: Text("sleep.mode.on.title", bundle: .module)) {
                    Button {
                        editing = SleepTriggerEditing(trigger: .sleepModeOn(), isNew: true)
                    } label: {
                        Text("sleep.editor.add", bundle: .module)
                    }
                    .buttonStyle(.macQuiet)
                    .macPopover(item: edited { $0.isNew && $0.trigger.kind == .sleepModeOn }, width: 300) { editor($0) }
                }
            }
        }
        .accessibilityIdentifier(MacSleepIdentifiers.modeOn)
    }

    var focusOff: some View {
        SleepRow(
            symbol: "moon.zzz.fill",
            tint: .indigo,
            title: Text("sleep.mode.off.title", bundle: .module),
            subtitle: Text("sleep.mode.off.subtitle", bundle: .module)
        ) {
            Toggle(isOn: SleepBindings.showing(store.state.turnsOffSleepFocus) {
                store.setting(.setSwitch(.turnsOffSleepFocus, isOn: $0))
            }) {
                Text("sleep.mode.off.title", bundle: .module)
            }
            .accessibilityIdentifier(MacSleepIdentifiers.modeOff)
        }
    }

    func row(
        _ trigger: SleepShortcutTrigger,
        symbol: String,
        tint: Color,
        title: String,
        subtitle: String? = nil
    ) -> some View {
        Button { editing = SleepTriggerEditing(trigger: trigger, isNew: false) } label: {
            SleepRow(
                symbol: symbol, tint: tint, title: Text(verbatim: title), subtitle: subtitle.map { Text(verbatim: $0) }
            ) {
                Text(verbatim: trigger.code)
                    .font(.system(size: 12, design: .monospaced))
                    .foregroundStyle(.secondary)
            }
            .macRow()
        }
        .buttonStyle(.plain)
        .help(Text("sleep.trigger.edit", bundle: .module))
        .contextMenu {
            Button { editing = SleepTriggerEditing(trigger: trigger, isNew: false) } label: {
                Text("sleep.trigger.edit", bundle: .module)
            }
            Button(role: .destructive) { delete(trigger) } label: { Text("sleep.trigger.delete", bundle: .module) }
        }
        .macPopover(item: edited { !$0.isNew && $0.id == trigger.id }, width: 300) { editor($0) }
    }

    func editor(_ editing: SleepTriggerEditing) -> some View {
        SleepTriggerEditor(
            editing: editing,
            save: { trigger in replace(store.currentState.shortcutTriggers.saving(trigger)) },
            delete: { delete(editing.trigger) },
            close: { self.editing = nil }
        )
    }

    /// The open popover, for the control it belongs to.
    func edited(where belongs: @escaping (SleepTriggerEditing) -> Bool) -> Binding<SleepTriggerEditing?> {
        Binding(get: { editing.flatMap { belongs($0) ? $0 : nil } }, set: { value in
            // Another trigger's popover can be open by the time this one has closed.
            if value == nil, editing.map(belongs) == true { editing = nil }
        })
    }

    var newTrigger: SleepShortcutTrigger? {
        SleepTriggerPlan.newCode(avoiding: Set(triggers.custom.map(\.code)), among: SleepTriggerPlan.shortcutCodes)
            .map { SleepShortcutTrigger(anchor: .alarm, offsetMinutes: -15, code: $0) }
    }

    func delete(_ trigger: SleepShortcutTrigger) {
        replace(store.currentState.shortcutTriggers.removing(id: trigger.id))
    }

    func replace(_ triggers: [SleepShortcutTrigger]) {
        store.setting(.triggers(.replace(triggers)))
    }
}

/// A trigger while its popover is open.
struct SleepTriggerEditing: Identifiable {

    let trigger: SleepShortcutTrigger
    let isNew: Bool

    var id: String { trigger.id }
}

/// When a trigger comes, as its popover asks for it: before, at or after its moment, and by how many minutes.
struct SleepTriggerTiming: Equatable {

    // MARK: - Direction
    enum Direction: Hashable {

        case before, exactly, after
    }

    var direction: Direction
    /// Kept while the direction is `exactly`, for the way back.
    var minutes: Int

    // MARK: - Init
    init(offsetMinutes: Int) {
        switch offsetMinutes {
        case ..<0: direction = .before
        case 0: direction = .exactly
        default: direction = .after
        }
        minutes = offsetMinutes == 0 ? 15 : abs(offsetMinutes)
    }

    var offsetMinutes: Int {
        switch direction {
        case .before: -minutes
        case .exactly: 0
        case .after: minutes
        }
    }
}

// MARK: - Editor
/// One trigger: around which moment of the night its notification comes, how long before or after it, and what the
/// notification says.
private struct SleepTriggerEditor: View {

    // MARK: - Dependencies
    let editing: SleepTriggerEditing
    let save: (SleepShortcutTrigger) -> Void
    let delete: () -> Void
    let close: () -> Void

    // MARK: - State
    @State private var anchor: SleepTriggerAnchor
    @State private var timing: SleepTriggerTiming

    // MARK: - Init
    init(
        editing: SleepTriggerEditing,
        save: @escaping (SleepShortcutTrigger) -> Void,
        delete: @escaping () -> Void,
        close: @escaping () -> Void
    ) {
        self.editing = editing
        self.save = save
        self.delete = delete
        self.close = close
        _anchor = State(initialValue: editing.trigger.anchor)
        _timing = State(initialValue: SleepTriggerTiming(offsetMinutes: editing.trigger.offsetMinutes))
    }

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("sleep.trigger.title", bundle: .module).font(MacTypography.bodyStrong)
            if editing.trigger.kind == .custom { anchorPicker }
            directionPicker
            if timing.direction != .exactly { minutesField }
            preview
            HStack {
                if !editing.isNew {
                    Button(role: .destructive) { delete(); close() } label: {
                        Text("sleep.trigger.delete", bundle: .module).foregroundStyle(Theme.Colors.destructive)
                    }
                    .buttonStyle(.macQuiet)
                    .accessibilityIdentifier(MacSleepIdentifiers.triggerDelete)
                }
                Spacer()
                Button(action: close) { Text("sleep.trigger.cancel", bundle: .module) }.buttonStyle(.macQuiet)
                Button { save(trigger); close() } label: { Text("sleep.trigger.save", bundle: .module) }
                    .buttonStyle(.macPrimary)
                    .keyboardShortcut(.defaultAction)
                    .accessibilityIdentifier(MacSleepIdentifiers.triggerSave)
            }
        }
        .padding(14)
    }
}

// MARK: - Subviews
private extension SleepTriggerEditor {

    var trigger: SleepShortcutTrigger {
        var trigger = editing.trigger
        trigger.anchor = anchor
        trigger.offsetMinutes = timing.offsetMinutes
        return trigger
    }

    var anchorPicker: some View {
        Picker(selection: $anchor) {
            Text("sleep.trigger.anchor.alarm", bundle: .module).tag(SleepTriggerAnchor.alarm)
            Text("sleep.trigger.anchor.bedtime", bundle: .module).tag(SleepTriggerAnchor.bedtime)
        } label: {
            Text("sleep.trigger.anchor", bundle: .module)
        }
        .tint(.primary)
        .accessibilityIdentifier(MacSleepIdentifiers.triggerAnchor)
    }

    var directionPicker: some View {
        Picker(selection: $timing.direction) {
            Text("sleep.trigger.when.before", bundle: .module).tag(SleepTriggerTiming.Direction.before)
            Text("sleep.trigger.when.at", bundle: .module).tag(SleepTriggerTiming.Direction.exactly)
            Text("sleep.trigger.when.after", bundle: .module).tag(SleepTriggerTiming.Direction.after)
        } label: {
            Text("sleep.trigger.when", bundle: .module)
        }
        .pickerStyle(.segmented)
        .labelsHidden()
        .buttonSizing(.flexible)
        .accessibilityIdentifier(MacSleepIdentifiers.triggerDirection)
    }

    var minutesField: some View {
        Stepper(value: $timing.minutes, in: 5...480, step: 5) {
            HStack {
                Text("sleep.trigger.minutes", bundle: .module)
                Spacer()
                Text("sleep.trigger.minutes.value \(timing.minutes)", bundle: .module)
                    .monospacedDigit()
                    .foregroundStyle(.secondary)
            }
        }
        .accessibilityIdentifier(MacSleepIdentifiers.triggerMinutes)
    }

    var preview: some View {
        VStack(alignment: .leading, spacing: 3) {
            Text("sleep.trigger.preview", bundle: .module).font(MacTypography.caption).foregroundStyle(.secondary)
            Text(verbatim: "\(SleepTriggerText.line(of: trigger)) (\(trigger.code))")
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.primary.opacity(0.05), in: .rect(cornerRadius: MacMetrics.Radius.small))
    }
}
