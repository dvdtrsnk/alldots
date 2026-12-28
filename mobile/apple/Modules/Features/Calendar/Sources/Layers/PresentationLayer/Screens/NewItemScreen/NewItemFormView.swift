import CoreKit
import DesignSystem
import SwiftUI

/// The fields of the new item sheet, laid out as the system Calendar lays out a new event and a new reminder. An
/// event has a bar in its calendar's colour beside its title and its time, then its place, its calendar, alert and
/// travel time, and its notes and link. A task has its notes under its title, its day and time, its repeat, the
/// space it belongs to when the person may add to one, and a flag. Either takes a project; a shared project's item
/// has no calendar or space of its own to choose, and its task says who it is for.
struct NewItemFormView: View {

    // MARK: - Dependencies
    @Binding var form: NewItemForm
    /// The calendars a new event can be put on, by where they come from; a space's calendar stands for the space a
    /// new task can be put in.
    let groups: [NewItemCalendarGroup]
    /// The projects a new item can be put in, and the user id of the person.
    let projects: [ProjectRef]
    let me: String?
    let people: NewItemPeople
    /// The message of a failed save, shown above the fields.
    let failure: String?

    // MARK: - State
    @State private var isChoosingCalendar = false
    @State private var isChoosingProject = false
    /// The tenant whose members the picker over the form offers.
    @State private var pickingPeopleOf: PeopleSpace?
    /// The title takes the keyboard as the sheet opens, as the system Calendar's does.
    @FocusState private var isTitleFocused: Bool

    // MARK: - Body
    var body: some View {
        ScrollView {
            VStack(spacing: Theme.Spacing.medium) {
                if let failure {
                    Label { Text(failure) } icon: { Image(systemName: "exclamationmark.triangle.fill") }
                        .foregroundStyle(Theme.Colors.destructive)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(NewItemCard.rowPadding)
                        .newItemCard()
                        .accessibilityIdentifier(CalendarSheetIdentifiers.newItemFailure)
                }
                if isEvent {
                    eventFields
                } else {
                    taskFields
                }
            }
            .padding(.horizontal, Theme.Spacing.medium)
            .padding(.vertical, Theme.Spacing.small)
            .frame(maxWidth: Theme.Layout.formWidth + 120)
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .background(Theme.Colors.groupedBackground)
        .onChange(of: form.kind) { form.fitRepeatToKind() }
        .onChange(of: projects) { previous, current in form.keep(current, previous: previous) }
        .sheet(isPresented: $isChoosingProject) {
            NewItemProjectChooser(
                projects: projects, chosenId: form.projectId,
                onChoose: { form.setProject($0, in: projects) }
            )
            .presentationDetents([.medium, .large])
        }
        .sheet(item: $pickingPeopleOf) { space in peoplePicker(of: space.id) }
    }
}

// MARK: - Event
private extension NewItemFormView {

    var isEvent: Bool {
        form.kind == .event
    }

    @ViewBuilder var eventFields: some View {
        HStack(alignment: .top, spacing: 10) {
            Capsule()
                .fill(chosenColor)
                .frame(width: 5)
                .accessibilityHidden(true)
            VStack(spacing: Theme.Spacing.medium) {
                titleField
                    .padding(.horizontal, NewItemCard.rowPadding + 4)
                    .frame(minHeight: Theme.Layout.rowHeight + 10)
                    .newItemCard()
                NewItemEventSchedule(form: $form)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        VStack(spacing: Theme.Spacing.small) {
            NewItemHeading(key: "newItem.place")
            iconField("location", key: "newItem.place.prompt", text: $form.place)
                .newItemCard()
                .accessibilityIdentifier(CalendarSheetIdentifiers.newItemPlace)
        }
        VStack(spacing: Theme.Spacing.small) {
            NewItemHeading(key: "newItem.options")
            if !projects.isEmpty {
                projectRow.newItemCard()
            }
            if !calendars.isEmpty && shared == nil {
                calendarRow.newItemCard()
            }
            VStack(spacing: 0) {
                NewItemRow(systemImage: "bell", key: "newItem.alert") {
                    NewItemDurationMenu(
                        minutes: $form.alertMinutes,
                        presets: form.timed ? NewItemOptions.timedAlerts : NewItemOptions.allDayAlerts,
                        range: NewItemOptions.alertRange,
                        name: { NewItemOptions.alertName($0, allDay: !form.timed) },
                        customTitle: "newItem.alert",
                        identifier: CalendarSheetIdentifiers.newItemAlert
                    )
                }
                if form.timed {
                    NewItemDivider(inset: NewItemCard.rowPadding + NewItemCard.iconWidth + 12)
                    NewItemRow(systemImage: "car.fill", key: "newItem.travel") {
                        NewItemDurationMenu(
                            minutes: $form.travelMinutes,
                            presets: NewItemOptions.travels,
                            range: NewItemOptions.travelRange,
                            name: NewItemOptions.travelName,
                            customTitle: "newItem.travel",
                            identifier: CalendarSheetIdentifiers.newItemTravel
                        )
                    }
                }
            }
            .newItemCard()
        }
        VStack(spacing: Theme.Spacing.small) {
            NewItemHeading(key: "newItem.details")
            VStack(spacing: 0) {
                iconField("text.alignleft", key: "newItem.notes", text: $form.notes, multiline: true)
                    .accessibilityIdentifier(CalendarSheetIdentifiers.newItemNotes)
                NewItemDivider(inset: NewItemCard.rowPadding + NewItemCard.iconWidth + 12)
                iconField("link", key: "newItem.url", text: $form.url)
                    .accessibilityIdentifier(CalendarSheetIdentifiers.newItemUrl)
            }
            .newItemCard()
        }
    }

    var calendars: [NewItemCalendar] {
        groups.flatMap(\.calendars)
    }

    /// The chosen calendar's colour and name, and its source when another calendar has the same name; a tap opens
    /// the chooser, which lists the calendars by source.
    var calendarRow: some View {
        Button { isChoosingCalendar = true } label: {
            NewItemRow(systemImage: "calendar", key: "newItem.calendar") {
                HStack(spacing: 6) {
                    Circle().fill(chosenColor).frame(width: 12, height: 12)
                    Text(chosen.map(NewItemOptions.label(of:)) ?? "")
                    Image(systemName: "chevron.right").font(.footnote.weight(.semibold))
                }
                .foregroundStyle(.secondary)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(CalendarSheetIdentifiers.newItemCalendar)
        .sheet(isPresented: $isChoosingCalendar) {
            NewItemCalendarChooser(
                choices: NewItemCalendarChoices(groups: groups, chosenId: calendar.wrappedValue),
                onChoose: { calendar.wrappedValue = $0 }
            )
            .presentationDetents([.medium, .large])
        }
    }

    var shared: ProjectRef? { form.sharedProject(in: projects) }

    var chosen: NewItemCalendar? {
        calendars.first { $0.id == calendar.wrappedValue }
    }

    var chosenColor: Color {
        let color = NewItemFormView.barColor(shared: shared, calendar: chosen)
        return color.flatMap { Color(hex: $0) } ?? Theme.Colors.accent
    }

    /// The chosen calendar; until the person picks one, the default calendar (or the first) shows as chosen.
    var calendar: Binding<String> {
        Binding(
            get: {
                let shown = form.shownCalendarId(in: projects, groups: groups)
                guard shown.isEmpty else { return shown }
                return (calendars.first(where: \.isDefault) ?? calendars.first)?.id ?? ""
            },
            set: { form.setCalendar($0, in: projects, groups: groups) }
        )
    }
}

// MARK: - Task
private extension NewItemFormView {

    /// The spaces a task can be put in.
    var spaces: [NewItemSpace] {
        groups.compactMap(\.space)
    }

    var space: Binding<String> {
        Binding(get: { form.shownSpaceId(in: projects) }, set: { form.setSpace($0, in: projects) })
    }

    @ViewBuilder var taskFields: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.small) {
            titleField
            TextField(
                text: $form.notes,
                prompt: Text("newItem.notes", tableName: "Sheets", bundle: .module),
                axis: .vertical
            ) {
                Text("newItem.notes", tableName: "Sheets", bundle: .module)
            }
            .foregroundStyle(.secondary)
            .accessibilityIdentifier(CalendarSheetIdentifiers.newItemNotes)
        }
        .padding(.horizontal, NewItemCard.rowPadding + 4)
        .padding(.vertical, NewItemCard.rowPadding)
        .newItemCard()
        VStack(spacing: Theme.Spacing.small) {
            NewItemHeading(key: "newItem.schedule")
            NewItemTaskSchedule(form: $form)
        }
        NewItemRow(systemImage: "repeat", key: "newItem.repeat") {
            NewItemRepeatMenu(repeatRule: $form.repeatRule, choices: NewItemRepeat.choices(for: .task))
        }
        .newItemCard()
        if !spaces.isEmpty && shared == nil {
            NewItemRow(systemImage: "person.2", key: "newItem.space") {
                NewItemSpaceMenu(spaceId: space, spaces: spaces)
            }
            .newItemCard()
        }
        if !projects.isEmpty {
            projectRow.newItemCard()
        }
        if let spaceId = shared?.spaceId {
            peopleRow(of: spaceId).newItemCard()
        }
        NewItemRow(systemImage: "flag.fill", key: "newItem.flag", tint: .orange) {
            Toggle(isOn: $form.flagged) { Text("newItem.flag", tableName: "Sheets", bundle: .module) }
                .labelsHidden()
                .accessibilityIdentifier(CalendarSheetIdentifiers.newItemFlag)
        }
        .newItemCard()
    }
}

// MARK: - Project
extension NewItemFormView {

    /// The colour the calendar will draw the new item in: the shared project's, else the chosen calendar's.
    static func barColor(shared: ProjectRef?, calendar: NewItemCalendar?) -> String? {
        shared.map(\.eventColor) ?? calendar?.color
    }
}

private extension NewItemFormView {

    struct PeopleSpace: Identifiable {
        let id: String
    }

    var projectRow: some View {
        Button { isChoosingProject = true } label: {
            NewItemRow(systemImage: "folder", key: "newItem.project") {
                HStack(spacing: 6) {
                    if let project = projects.first(where: { $0.id == form.projectId }) {
                        Text(project.title)
                        if project.isShared { SharedProjectMark() }
                    } else {
                        Text("newItem.project.none", tableName: "Sheets", bundle: .module)
                    }
                    Image(systemName: "chevron.right").font(.footnote.weight(.semibold))
                }
                .foregroundStyle(.secondary)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(CalendarSheetIdentifiers.newItemProject)
    }

    func peopleRow(of spaceId: String) -> some View {
        Button { pickingPeopleOf = PeopleSpace(id: spaceId) } label: {
            HStack(spacing: 12) {
                Image(systemName: "person.crop.circle.badge.checkmark")
                    .foregroundStyle(.secondary)
                    .frame(width: NewItemCard.iconWidth)
                Text(verbatim: people.title)
                Spacer(minLength: Theme.Spacing.small)
                Text(verbatim: people.summary(form.assignees)).foregroundStyle(.secondary)
                Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.secondary)
            }
            .padding(.horizontal, NewItemCard.rowPadding)
            .frame(minHeight: Theme.Layout.rowHeight)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(CalendarSheetIdentifiers.newItemAssignees)
    }

    /// A project chosen while the picker was open has members of its own, whom this picker did not offer.
    func peoplePicker(of spaceId: String) -> some View {
        people.picker(spaceId, form.assignees ?? me.map { [$0] } ?? []) { userIds in
            guard shared?.spaceId == spaceId else { return }
            form.assignees = userIds
        }
    }
}

// MARK: - Fields
private extension NewItemFormView {

    var titleField: some View {
        TextField(text: $form.title, prompt: Text("newItem.name.prompt", tableName: "Sheets", bundle: .module)) {
            if isEvent {
                Text("newItem.name.event", tableName: "Sheets", bundle: .module)
            } else {
                Text("newItem.name.task", tableName: "Sheets", bundle: .module)
            }
        }
        .font(.title2.weight(.semibold))
        .focused($isTitleFocused)
        .defaultFocus($isTitleFocused, true)
        .onAppear { isTitleFocused = true }
        .accessibilityIdentifier(CalendarSheetIdentifiers.newItemTitle)
    }

    /// A text field in its own card row, a grey symbol before it.
    func iconField(
        _ systemImage: String, key: LocalizedStringKey, text: Binding<String>, multiline: Bool = false
    ) -> some View {
        HStack(spacing: 12) {
            Image(systemName: systemImage)
                .foregroundStyle(.secondary)
                .frame(width: NewItemCard.iconWidth)
            TextField(
                text: text,
                prompt: Text(key, tableName: "Sheets", bundle: .module),
                axis: multiline ? .vertical : .horizontal
            ) {
                Text(key, tableName: "Sheets", bundle: .module)
            }
            .lineLimit(multiline ? 1...8 : 1...1)
        }
        .padding(.horizontal, NewItemCard.rowPadding)
        .padding(.vertical, multiline ? 12 : 0)
        .frame(minHeight: Theme.Layout.rowHeight + 8)
    }
}

// MARK: - Preview
#Preview("Event") {
    @Previewable @State var form = NewItemForm(day: "2026-10-16")
    NavigationStack {
        NewItemFormView(
            form: $form, groups: NewItemState.preview.groups, projects: [], me: nil, people: .preview, failure: nil
        )
    }
}

#Preview("Task") {
    @Previewable @State var form = {
        var form = NewItemForm(day: "2026-10-16")
        form.kind = .task
        return form
    }()
    NavigationStack {
        NewItemFormView(form: $form, groups: [], projects: [], me: nil, people: .preview, failure: nil)
    }
}

extension NewItemPeople {

    static var preview: NewItemPeople {
        NewItemPeople(title: "Assigned to", summary: { _ in "Me" }, picker: { _, _, _ in AnyView(EmptyView()) })
    }
}
