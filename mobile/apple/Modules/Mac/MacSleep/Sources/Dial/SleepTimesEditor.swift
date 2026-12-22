import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// Bedtime and wake-up of a schedule or a night: the dial that moves them, fields to type them in, and the length
/// against the sleep goal, with `options` under them. All of it is the shared draft; `onEnd` runs after a change that
/// is over, for a page that writes each change.
struct SleepTimesEditor<Options: View>: View {

    // MARK: - Dependencies
    let draft: SleepDraft
    /// Whether this is one night rather than a schedule, which changes how the goal reads.
    let isNight: Bool
    let send: (SleepAction) -> Void
    let onEnd: () -> Void
    let options: Options

    // MARK: - Init
    init(
        draft: SleepDraft,
        isNight: Bool,
        send: @escaping (SleepAction) -> Void,
        onEnd: @escaping () -> Void = {},
        @ViewBuilder options: () -> Options
    ) {
        self.draft = draft
        self.isNight = isNight
        self.send = send
        self.onEnd = onEnd
        self.options = options()
    }

    // MARK: - Body
    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .center, spacing: 32) {
                dial
                VStack(alignment: .leading, spacing: 20) {
                    times
                    length
                    options
                }
                .frame(minWidth: 268, maxWidth: .infinity, alignment: .leading)
            }
            VStack(alignment: .leading, spacing: 20) {
                dial.frame(maxWidth: .infinity)
                times
                length
                options
            }
        }
    }
}

// MARK: - Subviews
private extension SleepTimesEditor {

    var dial: some View {
        SleepDial(draft: draft, send: send, onEnd: onEnd).frame(width: 268, height: 268)
    }

    var times: some View {
        HStack(alignment: .top, spacing: 28) {
            time(
                "bed.double.fill", Theme.Colors.sleep, Text("sleep.editor.bed", bundle: .module), draft.bedMinutes, .bed
            )
            .accessibilityIdentifier(MacSleepIdentifiers.bedField)
            time("alarm", .secondary, wakeTitle, draft.wakeMinutes, .wake)
                .accessibilityIdentifier(MacSleepIdentifiers.wakeField)
        }
    }

    var wakeTitle: Text {
        draft.alarm ? Text("sleep.editor.alarm", bundle: .module) : Text("sleep.editor.wakeNoAlarm", bundle: .module)
    }

    func time(_ symbol: String, _ tint: Color, _ title: Text, _ minutes: Int, _ handle: SleepDialHandle) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 5) {
                Image(systemName: symbol).foregroundStyle(tint).accessibilityHidden(true)
                title.foregroundStyle(.secondary)
            }
            .font(MacTypography.groupHeader)
            .fixedSize()
            SleepTimeField(minutes: minutes, step: draft.stepMinutes, title: title) { minutes in
                send(.draft(.moveDial(handle, minutes: minutes)))
                onEnd()
            }
        }
    }

    var length: some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(verbatim: SleepFormat.duration(draft.durationMinutes))
                .font(.system(size: 24, weight: .semibold).monospacedDigit())
            HStack(alignment: .firstTextBaseline, spacing: 5) {
                Image(systemName: draft.meetsGoal ? "checkmark.circle.fill" : "exclamationmark.circle.fill")
                    .foregroundStyle(draft.meetsGoal ? Color.green : Color.orange)
                    .accessibilityHidden(true)
                Text(goalKey, bundle: .module).fixedSize(horizontal: false, vertical: true)
            }
            .font(MacTypography.body)
            .foregroundStyle(.secondary)
        }
    }

    var goalKey: LocalizedStringKey {
        if draft.meetsGoal { return isNight ? "sleep.night.goal.met" : "sleep.editor.goal.met" }
        return isNight ? "sleep.night.goal.missed" : "sleep.editor.goal.missed"
    }
}

/// A time of day to type or step through, in minutes after midnight, always on a 24-hour clock like the dial.
struct SleepTimeField: View {

    // MARK: - Dependencies
    let minutes: Int
    /// The step of the dial, which the arrows of the field move by too.
    let step: Int
    let title: Text
    let set: (Int) -> Void

    // MARK: - Body
    var body: some View {
        DatePicker(selection: selection, displayedComponents: .hourAndMinute) { title }
            .labelsHidden()
            .datePickerStyle(.stepperField)
            .controlSize(.large)
            .font(.system(size: 17, weight: .medium).monospacedDigit())
            .environment(\.timeZone, .gmt)
            .environment(\.calendar, Self.calendar)
            .environment(\.locale, Self.locale)
            .fixedSize()
    }

    private var selection: Binding<Date> {
        Binding(
            get: { Date(timeIntervalSince1970: Double(minutes) * 60) },
            set: { date in
                let parts = Self.calendar.dateComponents([.hour, .minute], from: date)
                let picked = (parts.hour ?? 0) * 60 + (parts.minute ?? 0)
                if picked != minutes { set(Self.stepped(from: minutes, to: picked, step: step)) }
            }
        )
    }

    /// The time to set when the field went from `minutes` to `picked`. Its arrows move by one minute, which the draft
    /// would round back, so a move by one is a move by `step`.
    static func stepped(from minutes: Int, to picked: Int, step: Int) -> Int {
        switch picked - minutes {
        case 1, -59: minutes + step
        case -1, 59: minutes - step
        default: picked
        }
    }

    // MARK: - Clock
    /// The minutes are no moment of a day of the person, so they are read in a zone of their own.
    private static let calendar: Calendar = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .gmt
        return calendar
    }()

    private static let locale: Locale = {
        var components = Locale.Components(locale: .current)
        components.hourCycle = .zeroToTwentyThree
        return Locale(components: components)
    }()
}
