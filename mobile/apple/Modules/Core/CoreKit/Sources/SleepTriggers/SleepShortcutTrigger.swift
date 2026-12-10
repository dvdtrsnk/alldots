import Foundation

/// The moment of the night a shortcut trigger is counted from.
public enum SleepTriggerAnchor: String, Codable, CaseIterable, Sendable {

    case bedtime
    case alarm
}

/// What the shortcut of a trigger does. A custom trigger's shortcut is empty and the person fills it; a Sleep mode one
/// arrives with its action, which turns the Sleep Focus on.
public enum SleepTriggerKind: String, Codable, CaseIterable, Sendable {

    case custom
    case sleepModeOn
}

/// One notification the person asked the app to post around their bedtime or alarm so that an Apple Shortcut can
/// react to it. `offsetMinutes` is negative before the anchor, positive after it. `code` is the short text the
/// notification carries and the shortcut's trigger filters on.
public struct SleepShortcutTrigger: Codable, Hashable, Identifiable, Sendable {

    /// The one code of the trigger that turns the Sleep Focus on, which no custom trigger takes.
    public static let sleepModeOnCode = "ON"

    public let id: String
    public var anchor: SleepTriggerAnchor
    public var offsetMinutes: Int
    public var code: String
    public var kind: SleepTriggerKind

    public init(
        id: String = UUID().uuidString,
        anchor: SleepTriggerAnchor,
        offsetMinutes: Int,
        code: String,
        kind: SleepTriggerKind = .custom
    ) {
        self.id = id
        self.anchor = anchor
        self.offsetMinutes = offsetMinutes
        self.code = code
        self.kind = kind
    }

    /// The trigger that turns the Sleep Focus on at bedtime.
    public static func sleepModeOn(id: String = UUID().uuidString, offsetMinutes: Int = 0) -> SleepShortcutTrigger {
        SleepShortcutTrigger(
            id: id,
            anchor: .bedtime,
            offsetMinutes: offsetMinutes,
            code: sleepModeOnCode,
            kind: .sleepModeOn
        )
    }

    /// A trigger saved before there were kinds is a custom one.
    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        anchor = try container.decode(SleepTriggerAnchor.self, forKey: .anchor)
        offsetMinutes = try container.decode(Int.self, forKey: .offsetMinutes)
        code = try container.decode(String.self, forKey: .code)
        kind = try container.decodeIfPresent(SleepTriggerKind.self, forKey: .kind) ?? .custom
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
    /// night whose alarm is off, and none posts on a night the person turned it off (`skipped`: the ids of the
    /// triggers, by night). Whole seconds, as the system's calendar trigger holds them.
    public static func fires(
        of triggers: [SleepShortcutTrigger],
        for moments: [SleepMoment],
        after now: Date,
        skipped: [String: Set<String>] = [:]
    ) -> [SleepTriggerFire] {
        var fires: [SleepTriggerFire] = []
        for trigger in triggers {
            for moment in moments {
                if trigger.anchor == .alarm && !moment.alarm { continue }
                if skipped[moment.night]?.contains(trigger.id) == true { continue }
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

    /// The first of `available` that no trigger in `taken` carries, or nil when the person uses them all.
    public static func newCode(avoiding taken: Set<String>, among available: [String]) -> String? {
        available.first { !taken.contains($0) }
    }
}

/// The triggers of this device, kept in its defaults: a notification is a device's own, so they are not synced.
/// A change reads, alters and writes the stored value under `lock`, so two changes from different threads do not lose
/// one another; reads of one stored value need none. The class holds nothing else that changes.
public final class SleepTriggerStore: @unchecked Sendable {

    public static let standard = SleepTriggerStore()
    /// Posted after every change, so the app plans the notifications again.
    public static let didChange = Notification.Name("SleepTriggerStore.didChange")

    private let defaults: UserDefaults
    private let lock = NSLock()
    private let key = "sleepShortcutTriggers"
    private let skipsKey = "sleepShortcutTriggerSkips"
    /// How many of the latest nights keep their skips, so the list does not grow for ever.
    private let keptSkippedNights = 60

    public init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    public func load() -> [SleepShortcutTrigger] {
        guard let data = defaults.data(forKey: key) else { return [] }
        return (try? JSONDecoder().decode([SleepShortcutTrigger].self, from: data)) ?? []
    }

    /// Adds `trigger`, or replaces the one with its id.
    public func save(_ trigger: SleepShortcutTrigger) {
        change {
            var all = load()
            if let index = all.firstIndex(where: { $0.id == trigger.id }) {
                all[index] = trigger
            } else {
                all.append(trigger)
            }
            write(all)
        }
    }

    public func remove(id: String) {
        change {
            write(load().filter { $0.id != id })
            let kept = skips().compactMapValues { ids -> Set<String>? in
                let rest = ids.subtracting([id])
                return rest.isEmpty ? nil : rest
            }
            writeSkips(kept)
        }
    }

    /// The ids of the triggers the person turned off, by night.
    public func skips() -> [String: Set<String>] {
        guard let data = defaults.data(forKey: skipsKey) else { return [:] }
        let stored = (try? JSONDecoder().decode([String: [String]].self, from: data)) ?? [:]
        return stored.mapValues(Set.init)
    }

    /// Turns the trigger `id` off for `night` only, or on again.
    public func setSkipped(_ skipped: Bool, id: String, night: String) {
        change {
            var all = skips()
            var ids = all[night] ?? []
            if skipped { ids.insert(id) } else { ids.remove(id) }
            all[night] = ids.isEmpty ? nil : ids
            writeSkips(all)
        }
    }

    /// Runs one read-alter-write under the lock and announces it after the lock is free.
    private func change(_ body: () -> Void) {
        lock.withLock(body)
        NotificationCenter.default.post(name: Self.didChange, object: nil)
    }

    private func writeSkips(_ skips: [String: Set<String>]) {
        let latest = skips.keys.sorted().suffix(keptSkippedNights)
        let kept = skips.filter { latest.contains($0.key) }.mapValues { $0.sorted() }
        defaults.set(try? JSONEncoder().encode(kept), forKey: skipsKey)
    }

    private func write(_ triggers: [SleepShortcutTrigger]) {
        defaults.set(try? JSONEncoder().encode(triggers), forKey: key)
    }
}
