import CoreKit
import SwiftUI

/// The shortcut triggers and the Sleep Focus switch as the sleep sheet shows them: what the person changed stays here
/// until `commit` writes it to the device's stores, and `discard` forgets it.
@MainActor
final class SleepTriggerDraft: ObservableObject {

    // MARK: - Published Properties
    @Published private(set) var triggers: [SleepShortcutTrigger]
    @Published var turnsOffOnStop: Bool

    // MARK: - Dependencies
    private let store: SleepTriggerStore
    private let modeOff: SleepModeOff

    // MARK: - Init
    init(store: SleepTriggerStore = .standard, modeOff: SleepModeOff = .standard) {
        self.store = store
        self.modeOff = modeOff
        triggers = store.load()
        turnsOffOnStop = modeOff.isEnabled
    }

    // MARK: - Methods
    var custom: [SleepShortcutTrigger] {
        triggers.filter { $0.kind == .custom }
    }

    var sleepModeOn: SleepShortcutTrigger? {
        triggers.first { $0.kind == .sleepModeOn }
    }

    /// Adds `trigger`, or replaces the one with its id.
    func save(_ trigger: SleepShortcutTrigger) {
        if let index = triggers.firstIndex(where: { $0.id == trigger.id }) {
            triggers[index] = trigger
        } else {
            triggers.append(trigger)
        }
    }

    func remove(id: String) {
        triggers.removeAll { $0.id == id }
    }

    /// Writes what differs from the stores: the triggers that are gone, new or changed, and the Focus switch.
    func commit() {
        let stored = store.load()
        for gone in stored where !triggers.contains(where: { $0.id == gone.id }) {
            store.remove(id: gone.id)
        }
        for trigger in triggers where !stored.contains(trigger) {
            store.save(trigger)
        }
        if modeOff.isEnabled != turnsOffOnStop { modeOff.isEnabled = turnsOffOnStop }
    }

    /// Shows what the stores hold again.
    func discard() {
        triggers = store.load()
        turnsOffOnStop = modeOff.isEnabled
    }
}
