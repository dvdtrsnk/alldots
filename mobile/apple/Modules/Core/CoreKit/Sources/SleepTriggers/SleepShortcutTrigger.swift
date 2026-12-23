import Foundation

/// The moment of the night a shortcut trigger is counted from.
public enum SleepTriggerAnchor: String, CaseIterable, Sendable {

    case bedtime
    case alarm
}

/// What the shortcut of a trigger does. A custom trigger's shortcut is empty and the person fills it; a Sleep mode one
/// arrives with its action, which turns the Sleep Focus on.
public enum SleepTriggerKind: String, CaseIterable, Sendable {

    case custom
    case sleepModeOn
}

/// One notification the person asked the app to post around their bedtime or alarm so that an Apple Shortcut can
/// react to it. `offsetMinutes` is negative before the anchor, positive after it. `code` is the short text the
/// notification carries and the shortcut's trigger filters on.
public struct SleepShortcutTrigger: Hashable, Identifiable, Sendable {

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
}

/// One planned night: the person goes to bed at `bedAt` and wakes at `wakeAt`, when `alarm` is on the plan rings.
/// `skippedTriggerIds` are the shortcut triggers the person turned off for this night only.
public struct SleepMoment: Hashable, Sendable {

    public let night: String
    public let bedAt: Date
    public let wakeAt: Date
    public let alarm: Bool
    public let skippedTriggerIds: Set<String>

    public init(night: String, bedAt: Date, wakeAt: Date, alarm: Bool, skippedTriggerIds: Set<String> = []) {
        self.night = night
        self.bedAt = bedAt
        self.wakeAt = wakeAt
        self.alarm = alarm
        self.skippedTriggerIds = skippedTriggerIds
    }
}

/// What the device posts its shortcut notifications from, all of it read from the server's data the device keeps: the
/// planned `moments`, the shortcut `triggers` the person set up and whether the Sleep Focus is turned off when the
/// alarm stops.
public struct SleepSchedule: Equatable, Sendable {

    public let moments: [SleepMoment]
    public let triggers: [SleepShortcutTrigger]
    public let turnsOffSleepFocus: Bool

    public init(moments: [SleepMoment], triggers: [SleepShortcutTrigger], turnsOffSleepFocus: Bool) {
        self.moments = moments
        self.triggers = triggers
        self.turnsOffSleepFocus = turnsOffSleepFocus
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

    /// The codes the iPhone app brings a ready-made shortcut for (`Modules/Features/Sleep/Resources/Shortcuts`): a new
    /// trigger takes one of them, and the iPhone gives any other code a new one when the trigger is opened there.
    public static let shortcutCodes: [String] = {
        let letters = "ABCDEFGHJKLMNPQRSTUVWXYZ".map(String.init)
        return letters.map { "2" + $0 } + letters.prefix(8).map { "3" + $0 }
    }()

    /// The notifications `triggers` post for `moments` after `now`, soonest first. A trigger on the alarm skips a
    /// night whose alarm is off, and none posts on a night the person turned it off. Whole seconds, as the system's
    /// calendar trigger holds them.
    public static func fires(
        of triggers: [SleepShortcutTrigger],
        for moments: [SleepMoment],
        after now: Date
    ) -> [SleepTriggerFire] {
        var fires: [SleepTriggerFire] = []
        for trigger in triggers {
            for moment in moments {
                if trigger.anchor == .alarm && !moment.alarm { continue }
                if moment.skippedTriggerIds.contains(trigger.id) { continue }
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
