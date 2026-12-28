@preconcurrency internal import SharedSDK

// MARK: - CalendarSleepDrag
extension CalendarSleepDrag {

    init(_ drag: SharedSDK.CalendarSleepDrag) {
        self.init(
            night: drag.night,
            bedMinutes: Int(drag.bedMinutes),
            wakeMinutes: Int(drag.wakeMinutes),
            committing: drag.committing,
            evening: drag.evening.map(CalendarSleep.init),
            morning: drag.morning.map(CalendarSleep.init),
            morningDay: drag.morningDay
        )
    }
}
