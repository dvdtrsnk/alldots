/// Accessibility identifiers of the area's elements, `sleep.<element>`.
enum MacSleepIdentifiers {

    static let page = "sleep.page"
    static let enabled = "sleep.enabled"
    /// Followed by the plan id, e.g. `sleep.plan.3f2a`.
    static let planPrefix = "sleep.plan."
    static let addPlan = "sleep.addPlan"
    static let deletePlan = "sleep.deletePlan"
    static let editor = "sleep.editor"
    static let editorCancel = "sleep.editor.cancel"
    static let editorConfirm = "sleep.editor.confirm"
    /// Followed by the ISO weekday, 1 for Monday up to 7 for Sunday.
    static let dayPrefix = "sleep.day."
    static let dial = "sleep.dial"
    static let dialBed = "sleep.dial.bed"
    static let dialWake = "sleep.dial.wake"
    static let bedField = "sleep.bedField"
    static let wakeField = "sleep.wakeField"
    static let alarm = "sleep.alarm"
    static let goal = "sleep.goal"
    static let prepReminder = "sleep.prepReminder"
    static let reminderLead = "sleep.reminderLead"
    static let muteSemp = "sleep.muteSemp"
    static let sound = "sleep.sound"
    static let snooze = "sleep.snooze"

    // MARK: - Nights
    /// Followed by the evening, e.g. `sleep.nights.2026-12-21`.
    static let nightPrefix = "sleep.nights."
    static let nightsPrevious = "sleep.nights.previous"
    static let nightsNext = "sleep.nights.next"
    static let nightsToday = "sleep.nights.today"
    static let nightPage = "sleep.night"
    static let nightPrevious = "sleep.night.previous"
    static let nightNext = "sleep.night.next"
    static let resetNight = "sleep.resetNight"
    static let openPlans = "sleep.openPlans"
    static let nightTriggerPrefix = "sleep.night.trigger."

    // MARK: - Codes
    static let wakeRequiresCode = "sleep.wake.requiresCode"
    static let wakeCodeField = "sleep.wake.codeField"
    static let wakeCodeAdd = "sleep.wake.codeAdd"
    static let wakeCodePrefix = "sleep.wake.code."

    // MARK: - Triggers
    static let triggerPrefix = "sleep.trigger."
    static let triggerAdd = "sleep.trigger.add"
    static let triggerAnchor = "sleep.trigger.anchor"
    static let triggerDirection = "sleep.trigger.direction"
    static let triggerMinutes = "sleep.trigger.minutes"
    static let triggerSave = "sleep.trigger.save"
    static let triggerDelete = "sleep.trigger.delete"
    static let modeOn = "sleep.mode.on"
    static let modeOff = "sleep.mode.off"
}
