import Foundation

/// The moment of the night a shortcut trigger is counted from.
public enum SleepTriggerAnchor: String, Codable, CaseIterable, Sendable {

    case bedtime
    case alarm
}

/// One notification the person asked the app to post around their bedtime or alarm so that an Apple Shortcut can
/// react to it. `offsetMinutes` is negative before the anchor, positive after it. `code` is the short text the
/// notification carries and the shortcut's trigger filters on.
public struct SleepShortcutTrigger: Codable, Hashable, Identifiable, Sendable {

    public let id: String
    public var anchor: SleepTriggerAnchor
    public var offsetMinutes: Int
    public var code: String

    public init(id: String = UUID().uuidString, anchor: SleepTriggerAnchor, offsetMinutes: Int, code: String) {
        self.id = id
        self.anchor = anchor
        self.offsetMinutes = offsetMinutes
        self.code = code
    }
}

/// One planned night: the person goes to bed at `bedAt` and wakes at `wakeAt`, when `alarm` is on the plan rings.
public struct SleepMoment: Hashable, Sendable {

    public let night: String
    public let bedAt: Date
    public let wakeAt: Date
    public let alarm: Bool

    public init(night: String, bedAt: Date, wakeAt: Date, alarm: Bool) {
        self.night = night
        self.bedAt = bedAt
        self.wakeAt = wakeAt
        self.alarm = alarm
    }
}

/// A notification a trigger posts for one night.
public struct SleepTriggerFire: Hashable, Sendable {

    public let identifier: String
    public let trigger: SleepShortcutTrigger
    public let date: Date
}

public enum SleepTriggerPlan {

    /// The identifier prefix of the notifications of the triggers, so a new plan replaces only them.
    public static let identifierPrefix = "trigger."

    /// The notifications `triggers` post for `moments` after `now`, soonest first. A trigger on the alarm skips a
    /// night whose alarm is off. Whole seconds, as the system's calendar trigger holds them.
    public static func fires(
        of triggers: [SleepShortcutTrigger],
        for moments: [SleepMoment],
        after now: Date
    ) -> [SleepTriggerFire] {
        var fires: [SleepTriggerFire] = []
        for trigger in triggers {
            for moment in moments {
                if trigger.anchor == .alarm && !moment.alarm { continue }
                let anchor = trigger.anchor == .bedtime ? moment.bedAt : moment.wakeAt
                let shifted = anchor.timeIntervalSince1970 + Double(trigger.offsetMinutes * 60)
                let date = Date(timeIntervalSince1970: shifted.rounded(.down))
                guard date > now else { continue }
                fires.append(SleepTriggerFire(
                    identifier: "\(identifierPrefix)\(trigger.id).\(moment.night)",
                    trigger: trigger,
                    date: date
                ))
            }
        }
        return fires.sorted { ($0.date, $0.identifier) < ($1.date, $1.identifier) }
    }

    private static let codeLetters = Array("ABCDEFGHJKLMNPQRSTUVWXYZ")
    private static let codeDigits = Array("23456789")

    /// A short code such as `P8-4K` that no trigger in `taken` carries.
    public static func newCode(avoiding taken: Set<String>) -> String {
        while true {
            guard let first = codeLetters.randomElement(), let second = codeDigits.randomElement(),
                  let third = codeDigits.randomElement(), let fourth = codeLetters.randomElement() else { return "A1-1A" }
            let code = String([first, second]) + "-" + String([third, fourth])
            if !taken.contains(code) { return code }
        }
    }
}

/// The triggers of this device, kept in its defaults: a notification is a device's own, so they are not synced.
public final class SleepTriggerStore: @unchecked Sendable {

    public static let standard = SleepTriggerStore()
    /// Posted after every change, so the app plans the notifications again.
    public static let didChange = Notification.Name("SleepTriggerStore.didChange")

    private let defaults: UserDefaults
    private let key = "sleepShortcutTriggers"

    public init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    public func load() -> [SleepShortcutTrigger] {
        guard let data = defaults.data(forKey: key) else { return [] }
        return (try? JSONDecoder().decode([SleepShortcutTrigger].self, from: data)) ?? []
    }

    /// Adds `trigger`, or replaces the one with its id.
    public func save(_ trigger: SleepShortcutTrigger) {
        var all = load()
        if let index = all.firstIndex(where: { $0.id == trigger.id }) {
            all[index] = trigger
        } else {
            all.append(trigger)
        }
        write(all)
    }

    public func remove(id: String) {
        write(load().filter { $0.id != id })
    }

    private func write(_ triggers: [SleepShortcutTrigger]) {
        defaults.set(try? JSONEncoder().encode(triggers), forKey: key)
        NotificationCenter.default.post(name: Self.didChange, object: nil)
    }
}
