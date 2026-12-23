import CoreKit
import MacKit
import SwiftUI

/// The Calendar area: the calendar, the invitations and the panel of a new event.
public enum MacCalendarPages: MacAreaPages {

    public static func view(for destination: MacDestination, models: any ScreenModelFactory) -> AnyView? {
        switch destination {
        case .calendar(let place): AnyView(MacCalendarScreen(place: place, models: models))
        case .invitations: AnyView(CalendarInvitationsPage(models: models))
        default: nil
        }
    }

    public static func quickCreate(_ what: MacQuickCreate, models: any ScreenModelFactory) -> AnyView? {
        guard case .event(let day, let startMinutes) = what else { return nil }
        return AnyView(CalendarQuickCreate(day: day, startMinutes: startMinutes, models: models))
    }
}

/// The invitations as a page of their own.
private struct CalendarInvitationsPage: View {

    let models: any ScreenModelFactory

    var body: some View {
        CalendarInvitations(model: models.makeInvitations())
            .frame(maxWidth: 520)
            .frame(maxWidth: .infinity)
            .macPage(title: String(localized: "invitations.title", bundle: .module), icon: nil)
    }
}

/// The form of a new event over any page, without a calendar behind it.
private struct CalendarQuickCreate: View {

    // MARK: - Dependencies
    @StateObject private var form: CalendarNewItem
    @State private var draft: CalendarDraft
    @Environment(\.macNavigator)
    private var navigator

    // MARK: - Init
    init(day: String?, startMinutes: Int?, models: any ScreenModelFactory) {
        let key = day ?? IsoDay.today()
        _form = StateObject(wrappedValue: CalendarNewItem(model: models.makeNewItem(day: key)))
        let first = CalDay(key: key) ?? CalDay(0)
        let hour = Calendar.current.component(.hour, from: .now)
        let start = min(startMinutes ?? (hour + 1) * 60, CalendarFormats.minutesPerDay - 60)
        _draft = State(initialValue: CalendarDraft(day: first, endDay: first, start: start, end: start + 60))
    }

    // MARK: - Body
    var body: some View {
        CalendarNewItemView(
            form: form, draft: $draft, submit: { form.submit(draft) }, cancel: { navigator.endCreate() }
        )
        .font(MacTypography.body)
        .observing(form.store) { effect in
            switch effect {
            case .created:
                form.made()
                navigator.endCreate()
            }
        }
        // The panel can be closed while the event is being made.
        .onDisappear { if form.isSaving { CalendarDesk.shared.finish(form) } }
    }
}
