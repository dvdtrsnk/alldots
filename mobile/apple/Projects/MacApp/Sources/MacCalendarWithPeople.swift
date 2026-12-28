import CoreKit
import MacCalendar
import MacKit
import MacTasks
import SwiftUI

/// The calendar's pages with the picker of the people of a shared project, which the tasks own. It comes with each
/// page, as a page of the window is hosted apart from the views around it.
enum MacCalendarWithPeople: MacAreaPages {

    static func view(for destination: MacDestination, models: any ScreenModelFactory) -> AnyView? {
        MacCalendarPages.view(for: destination, models: models).map { withPicker($0, models: models) }
    }

    static func quickCreate(_ what: MacQuickCreate, models: any ScreenModelFactory) -> AnyView? {
        MacCalendarPages.quickCreate(what, models: models).map { withPicker($0, models: models) }
    }

    private static func withPicker(_ content: AnyView, models: any ScreenModelFactory) -> AnyView {
        AnyView(content.environment(\.calendarMemberPicker) { spaceId, chosen, done in
            MacTasksPages.memberPicker(spaceId: spaceId, chosen: chosen, models: models, done: done)
        })
    }
}
