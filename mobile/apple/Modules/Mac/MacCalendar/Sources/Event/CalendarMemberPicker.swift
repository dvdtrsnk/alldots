import SwiftUI

/// The picker of the people of a shared project, which the app gives the calendar. `done` gets the picked user ids.
public typealias CalendarMemberPicker = @MainActor (
    _ spaceId: String, _ chosen: [String], _ done: @escaping @MainActor ([String]) -> Void
) -> AnyView

extension EnvironmentValues {

    @Entry public var calendarMemberPicker: CalendarMemberPicker?
}
