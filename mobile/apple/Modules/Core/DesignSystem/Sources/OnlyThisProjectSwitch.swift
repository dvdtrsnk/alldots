import SwiftUI

/// The "Only this project" switch of a project's lists. The shared layer's `includeSubprojects` says whether the
/// project stands for the projects below it too; the switch is the other way round, on for the project alone, so every
/// list that has one reads and writes it through here and the polarity is written once.
public enum OnlyThisProjectSwitch {

    /// Whether the switch is on for a list whose project does (`true`) or does not (`false`) count its subprojects.
    public static func isOn(includeSubprojects: Bool) -> Bool {
        !includeSubprojects
    }

    /// What a list counts once the person turned the switch on (`true`) or off (`false`).
    public static func includeSubprojects(whenOn isOn: Bool) -> Bool {
        !isOn
    }

    /// The binding of the toggle: it shows `includeSubprojects` as the switch and hands what the person chose back to
    /// `set` as the shared layer's flag.
    public static func binding(includeSubprojects: Bool, set: @escaping (Bool) -> Void) -> Binding<Bool> {
        Binding(
            get: { isOn(includeSubprojects: includeSubprojects) },
            set: { set(Self.includeSubprojects(whenOn: $0)) }
        )
    }
}
