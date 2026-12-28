import CoreKit
import MacKit
import SwiftUI

#Preview("New task of a shared project") {
    let form = CalendarNewItem(model: ScriptedNewItemScreenModel(state: NewItemState(
        phase: .editing, defaultDay: "2026-12-22",
        projects: [ProjectRef(id: "p", title: "Chata", color: "#FF9500", spaceId: "s", isShared: true, eventColor: "#FF9500")], me: "1"
    )))
    form.kind = .task
    form.choose(projectId: "p")
    let day = CalDay(year: 2026, month: 12, day: 22)
    return CalendarNewItemView(
        form: form, draft: .constant(CalendarDraft(day: day, endDay: day)), submit: {}, cancel: {}
    )
    .environment(\.calendarMemberPicker) { _, _, _ in AnyView(EmptyView()) }
    .frame(width: 320)
}
