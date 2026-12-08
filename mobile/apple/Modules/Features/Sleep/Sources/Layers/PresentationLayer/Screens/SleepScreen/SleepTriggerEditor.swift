import CoreKit
import DesignSystem
import SwiftUI

/// One shortcut trigger: around which moment of the night the notification comes, how long before or after it, the
/// text it will carry and the code the shortcut filters on. The sheet saves only on Save.
struct SleepTriggerEditor: View {

    private enum Direction: Hashable {
        case before, exactly, after
    }

    // MARK: - Dependencies
    let isNew: Bool
    let store: SleepTriggerStore
    private let id: String
    private let code: String

    // MARK: - State
    @State private var anchor: SleepTriggerAnchor
    @State private var direction: Direction
    @State private var minutes: Int
    @Environment(\.dismiss)
    private var dismiss
    @State private var showsGuide = false

    // MARK: - Init
    init(trigger: SleepShortcutTrigger, isNew: Bool, store: SleepTriggerStore) {
        self.isNew = isNew
        self.store = store
        id = trigger.id
        let others = Set(store.load().filter { $0.id != trigger.id }.map(\.code))
        code = SleepShortcutFile.bundledCode(for: trigger, others: others) ?? trigger.code
        _anchor = State(initialValue: trigger.anchor)
        let offset = trigger.offsetMinutes
        _direction = State(initialValue: offset < 0 ? .before : offset > 0 ? .after : .exactly)
        _minutes = State(initialValue: trigger.offsetMinutes == 0 ? 15 : abs(trigger.offsetMinutes))
    }

    // MARK: - Body
    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Picker(selection: $anchor) {
                        Text("sleep.trigger.anchor.alarm", bundle: .module).tag(SleepTriggerAnchor.alarm)
                        Text("sleep.trigger.anchor.bedtime", bundle: .module).tag(SleepTriggerAnchor.bedtime)
                    } label: {
                        Text("sleep.trigger.anchor", bundle: .module)
                    }
                    .accessibilityIdentifier(SleepIdentifiers.triggerAnchor)
                    Picker(selection: $direction) {
                        Text("sleep.trigger.when.before", bundle: .module).tag(Direction.before)
                        Text("sleep.trigger.when.at", bundle: .module).tag(Direction.exactly)
                        Text("sleep.trigger.when.after", bundle: .module).tag(Direction.after)
                    } label: {
                        Text("sleep.trigger.when", bundle: .module)
                    }
                    .pickerStyle(.segmented)
                    .accessibilityIdentifier(SleepIdentifiers.triggerDirection)
                    if direction != .exactly {
                        Stepper(value: $minutes, in: 5...480, step: 5) {
                            HStack {
                                Text("sleep.trigger.minutes", bundle: .module)
                                Spacer()
                                Text("sleep.trigger.minutes.value \(minutes)", bundle: .module)
                                    .foregroundStyle(.secondary)
                            }
                        }
                        .accessibilityIdentifier(SleepIdentifiers.triggerMinutes)
                    }
                }
                Section {
                    Text(verbatim: SleepTriggerText.line(of: trigger))
                    LabeledContent {
                        Text(verbatim: code).font(.body.monospaced())
                    } label: {
                        Text("sleep.trigger.code", bundle: .module)
                    }
                } header: {
                    Text("sleep.trigger.preview", bundle: .module)
                } footer: {
                    Text("sleep.trigger.preview.footer", bundle: .module)
                }
                Section {
                    Button(action: addShortcut) {
                        Label { Text("sleep.trigger.shortcut.add", bundle: .module) } icon: {
                            Image(systemName: "square.2.layers.3d")
                        }
                    }
                    .listRowButton()
                    .accessibilityIdentifier(SleepIdentifiers.triggerShortcut)
                } footer: {
                    Text(String(
                        format: String(localized: "sleep.trigger.shortcut.footer", bundle: .module),
                        locale: .current,
                        SleepTriggerText.shortcutName(of: trigger)
                    ))
                }
                if !isNew {
                    Section {
                        Button(role: .destructive) {
                            store.remove(id: id)
                            dismiss()
                        } label: {
                            Text("sleep.trigger.delete", bundle: .module)
                        }
                        .listRowButton()
                        .accessibilityIdentifier(SleepIdentifiers.triggerDelete)
                    }
                }
            }
            .formStyle(.grouped)
            .sheet(isPresented: $showsGuide) {
                SleepShortcutGuide(trigger: trigger)
                    .presentationDetents([.large])
            }
            .navigationTitle(Text("sleep.trigger.title", bundle: .module))
            .inlineNavigationTitle()
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button { dismiss() } label: { Text("sleep.trigger.cancel", bundle: .module) }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button {
                        store.save(trigger)
                        dismiss()
                    } label: {
                        Text("sleep.trigger.save", bundle: .module)
                    }
                    .accessibilityIdentifier(SleepIdentifiers.triggerSave)
                }
            }
        }
    }

    // MARK: - Private
    private var trigger: SleepShortcutTrigger {
        let offset = switch direction {
        case .before: -minutes
        case .exactly: 0
        case .after: minutes
        }
        return SleepShortcutTrigger(id: id, anchor: anchor, offsetMinutes: offset, code: code)
    }

    /// Saves the trigger so the app posts its notifications, puts its code on the pasteboard and shows the guide whose
    /// button opens the bundled shortcut for that code in Shortcuts.
    private func addShortcut() {
        store.save(trigger)
        #if os(iOS)
        UIPasteboard.general.string = code
        #else
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(code, forType: .string)
        #endif
        showsGuide = true
    }
}
