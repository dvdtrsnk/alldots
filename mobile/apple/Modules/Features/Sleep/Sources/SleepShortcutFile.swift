import CoreKit
import Foundation

/// The signed Apple Shortcuts bundled with the app, one per trigger code. Shortcuts takes only files Apple signed and
/// a changed byte breaks the signature, so the code a trigger filters on is fixed in each file and the trigger picks
/// one of them instead of making a new one.
public enum SleepShortcutFile {

    private static let fileExtension = "shortcut"

    /// The codes the bundle holds a shortcut for, in order.
    public static var availableCodes: [String] {
        (Bundle.module.urls(forResourcesWithExtension: fileExtension, subdirectory: nil) ?? [])
            .map { $0.deletingPathExtension().lastPathComponent }
            .sorted()
    }

    /// The code `trigger` filters on when the bundle holds a shortcut for it, otherwise the first free code of the
    /// bundle: a trigger saved before the bundle existed carries a code no shortcut has. Nil when none is free.
    public static func bundledCode(for trigger: SleepShortcutTrigger, others: Set<String>) -> String? {
        let available = availableCodes
        if available.contains(trigger.code) { return trigger.code }
        return SleepTriggerPlan.newCode(avoiding: others, among: available)
    }

    /// "Alldots – 15 minutes before the alarm (7G)": what the person sees in Shortcuts. The code keeps two
    /// triggers' shortcuts apart, so none is imported over another with the same name.
    public static func name(of trigger: SleepShortcutTrigger) -> String {
        let name = SleepTriggerText.shortcutName(of: trigger)
        return String(localized: "sleep.trigger.shortcut.name \(name) \(trigger.code)", bundle: .module)
    }

    /// Copies the shortcut of `trigger` under its display name to a temporary folder, as Shortcuts names an imported
    /// shortcut after its file. Nil when the bundle holds none for the code.
    public static func staged(for trigger: SleepShortcutTrigger) -> URL? {
        guard let source = Bundle.module.url(forResource: trigger.code, withExtension: fileExtension) else {
            return nil
        }
        let folder = FileManager.default.temporaryDirectory
            .appendingPathComponent("sleep-shortcuts", isDirectory: true)
            .appendingPathComponent(trigger.code, isDirectory: true)
        let target = folder.appendingPathComponent(name(of: trigger)).appendingPathExtension(fileExtension)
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
