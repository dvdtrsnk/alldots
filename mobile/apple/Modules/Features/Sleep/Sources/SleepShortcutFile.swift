import CoreKit
import Foundation

/// The signed Apple Shortcuts bundled with the app, one per trigger code. Shortcuts takes only files Apple signed and
/// a changed byte breaks the signature, so the code a trigger filters on is fixed in each file and the trigger picks
/// one of them instead of making a new one.
enum SleepShortcutFile {

    private static let fileExtension = "shortcut"
    /// The file that turns the Sleep Focus off when the alarm stops.
    private static let sleepModeOffFile = "OFF"

    /// The codes the bundle holds a shortcut for, in order, without the two of the Sleep mode, which no custom
    /// trigger takes.
    static var availableCodes: [String] {
        let reserved: Set = [SleepShortcutTrigger.sleepModeOnCode, sleepModeOffFile]
        return (Bundle.module.urls(forResourcesWithExtension: fileExtension, subdirectory: nil) ?? [])
            .map { $0.deletingPathExtension().lastPathComponent }
            .filter { !reserved.contains($0) }
            .sorted()
    }

    /// The code `trigger` filters on when the bundle holds a shortcut for it, otherwise the first free code of the
    /// bundle: a trigger saved before the bundle existed carries a code no shortcut has. Nil when none is free.
    static func bundledCode(for trigger: SleepShortcutTrigger, others: Set<String>) -> String? {
        if trigger.kind == .sleepModeOn { return SleepShortcutTrigger.sleepModeOnCode }
        let available = availableCodes
        if available.contains(trigger.code) { return trigger.code }
        return SleepTriggerPlan.newCode(avoiding: others, among: available)
    }

    /// "Alldots – 15 minutes before the alarm (7G)": what the person sees in Shortcuts. The code keeps two
    /// triggers' shortcuts apart, so none is imported over another with the same name.
    static func name(of trigger: SleepShortcutTrigger) -> String {
        let name = trigger.kind == .sleepModeOn
            ? String(localized: "sleep.trigger.name.sleepModeOn", bundle: .module)
            : SleepTriggerText.shortcutName(of: trigger)
        return String(localized: "sleep.trigger.shortcut.name \(name) \(trigger.code)", bundle: .module)
    }

    /// Copies the shortcut of `trigger` under its display name to a temporary folder, as Shortcuts names an imported
    /// shortcut after its file. Nil when the bundle holds none for the code.
    static func staged(for trigger: SleepShortcutTrigger) -> URL? {
        stage(resource: trigger.code, as: name(of: trigger))
    }

    /// Copies the shortcut that turns the Sleep Focus off under the name the app runs it by. Nil when the bundle holds
    /// none.
    static func stagedSleepModeOff() -> URL? {
        stage(resource: sleepModeOffFile, as: SleepModeOff.shortcutName)
    }

    private static func stage(resource: String, as name: String) -> URL? {
        guard let source = Bundle.module.url(forResource: resource, withExtension: fileExtension) else { return nil }
        let folder = FileManager.default.temporaryDirectory
            .appendingPathComponent("sleep-shortcuts", isDirectory: true)
            .appendingPathComponent(resource, isDirectory: true)
        let target = folder.appendingPathComponent(name).appendingPathExtension(fileExtension)
        do {
            try? FileManager.default.removeItem(at: folder)
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try FileManager.default.copyItem(at: source, to: target)
            return target
        } catch {
            return nil
        }
    }
}
