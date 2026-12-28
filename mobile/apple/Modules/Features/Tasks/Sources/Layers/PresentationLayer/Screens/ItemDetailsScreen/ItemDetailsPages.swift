import CoreKit
import DesignSystem
import ItemMoves
import SwiftUI

/// The lists the Podrobnosti sheet pushes inside itself.
enum ItemDetailsPage: Hashable {

    case project
    case people
    case repeats
    /// The editor of a task's own repeat rule.
    case customRepeat
    /// Everyone an event's meeting invites.
    case invited
}

/// The projects to put the item in, or none. Each project is shown with the names above it ("Parent > Child"). The
/// shared layer narrows the list to what the search finds, by the project's own name and by any name above it, so the
/// page only draws `state.projectChoices` and tells the shared layer what was typed.
struct ProjectPickerPage: View {

    // MARK: - Dependencies
    let state: ItemDetailsState
    let send: (ItemDetailsAction) -> Void
    let pick: () -> Void

    // MARK: - Body
    var body: some View {
        ChoicesContent(phase: state.choices, retry: { send(.loadChoices) }, content: {
            Form {
                Section {
                    Button { choose(nil) } label: {
                        row(selected: state.project == nil) {
                            Text("details.noProject", bundle: .module).foregroundStyle(Color.primary)
                        }
                    }
                    .listRowButton()
                    .accessibilityIdentifier(TasksIdentifiers.detailsProjectNone)
                    ForEach(state.projectChoices) { project in
                        Button { choose(project.id) } label: {
                            row(selected: state.project?.id == project.id) {
                                Label {
                                    HStack(spacing: 4) {
                                        Text(ProjectPath.text(project.path))
                                            .foregroundStyle(Color.primary)
                                            .lineLimit(2)
                                        if project.isShared { SharedProjectMark() }
                                    }
                                } icon: {
                                    Image(systemName: "square.fill")
                                        .foregroundStyle(Color(hex: project.color) ?? Color.secondary.opacity(0.4))
                                }
                            }
                        }
                        .listRowButton()
                        .accessibilityLabel(Text(choiceLabel(project)))
                        .accessibilityIdentifier(TasksIdentifiers.detailsProjectRowPrefix + project.id)
                    }
                } footer: {
                    Text(footerKey, bundle: .module)
                }
                if noMatch {
                    Section { Text("details.project.noMatch", bundle: .module).foregroundStyle(.secondary) }
                }
            }
        })
        .searchable(text: search, prompt: Text("details.project.search", bundle: .module))
        .navigationTitle(Text("details.project", bundle: .module))
        .inlineNavigationTitle()
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(TasksIdentifiers.detailsProjectPicker)
        .task { send(.loadChoices) }
    }
}

// MARK: - Private
private extension ProjectPickerPage {

    /// A search that leaves no project, said under the "no project" choice that is always there.
    var noMatch: Bool {
        !state.projectSearch.isEmpty && state.projectChoices.isEmpty
    }

    var footerKey: LocalizedStringKey {
        state.projectLink?.state == .inherited ? "details.project.hintLinked" : "details.project.hint"
    }

    /// What is typed in the search field is the shared layer's, so a page that opens again shows what it holds.
    var search: Binding<String> {
        Binding(get: { state.projectSearch }, set: { send(.searchProjects($0)) })
    }

    func choiceLabel(_ project: ProjectRef) -> String {
        let path = project.path.joined(separator: ", ")
        return project.isShared ? path + ", " + String(localized: "project.shared", bundle: .module) : path
    }

    /// Picking a project writes it and returns to the sheet.
    func choose(_ id: String?) {
        send(.selectProject(id))
        pick()
    }

    func row<Content: View>(selected: Bool, @ViewBuilder content: () -> Content) -> some View {
        HStack(spacing: Theme.Spacing.small) {
            content()
            Spacer()
            if selected { Image(systemName: "checkmark").foregroundStyle(Theme.Colors.accent) }
        }
        .contentShape(Rectangle())
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

/// The people of a task or an event: tap to add or remove each.
struct PeoplePickerPage: View {

    // MARK: - Dependencies
    let state: ItemDetailsState
    let send: (ItemDetailsAction) -> Void

    // MARK: - Body
    var body: some View {
        ChoicesContent(phase: state.choices, retry: { send(.loadChoices) }, content: {
            List {
                Section {
                    ForEach(state.personChoices) { person in row(person) }
                } footer: {
                    Text(state.kind == .event ? "details.people.hintEvent" : "details.people.hint", bundle: .module)
                }
                if !state.ownPersonChoices.isEmpty {
                    Section {
                        ForEach(state.ownPersonChoices) { person in row(person) }
                    } header: {
                        Text(verbatim: BringText.ownHeading)
                    }
                }
            }
        })
        .navigationTitle(Text("details.people", bundle: .module))
        .inlineNavigationTitle()
        .task { send(.loadChoices) }
        .bringQuestion(
            state.bring,
            isReady: !state.showsNotice,
            confirm: { send(.confirmBring) },
            onlyMe: { send(.linkOnlyForMe) },
            cancel: { send(.dismissBring) }
        )
    }
}

// MARK: - Private
private extension PeoplePickerPage {

    func row(_ person: EntityRef) -> some View {
        let selected = state.people.contains { $0.id == person.id }
        return Button { send(.togglePerson(person.id)) } label: {
            HStack(spacing: Theme.Spacing.small) {
                Text(initials(person.title))
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(.white)
                    .frame(width: 30, height: 30)
                    .background(Color(hex: person.color) ?? Theme.Colors.accent, in: Circle())
                Text(person.title).foregroundStyle(Color.primary)
                Spacer()
                if selected { Image(systemName: "checkmark").foregroundStyle(Theme.Colors.accent) }
            }
        }
        .accessibilityAddTraits(selected ? .isSelected : [])
        .listRowButton()
    }

    func initials(_ name: String) -> String {
        name.split(separator: " ").prefix(2).compactMap(\.first).map(String.init).joined().uppercased()
    }
}

/// How often a task repeats: a preset, or a rule of its own composed in the custom editor.
struct RepeatPickerPage: View {

    // MARK: - Dependencies
    let state: ItemDetailsState
    let send: (ItemDetailsAction) -> Void
    let pick: () -> Void

    // MARK: - Body
    var body: some View {
        Form {
            Section {
                ForEach(presets, id: \.self) { option in
                    Button {
                        send(.setRepeat(option))
                        pick()
                    } label: {
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(presetTitle(option))
                                    .foregroundStyle(Color.primary)
                                if option == .never {
                                    Text("details.repeat.neverHint", bundle: .module)
                                        .font(.footnote)
                                        .foregroundStyle(Theme.Colors.secondaryText)
                                }
                            }
                            Spacer()
                            if state.repeats == option {
                                Image(systemName: "checkmark").foregroundStyle(Theme.Colors.accent)
                            }
                        }
                    }
                    .listRowButton()
                    .accessibilityAddTraits(state.repeats == option ? .isSelected : [])
                    .accessibilityIdentifier(TasksIdentifiers.repeatPresetPrefix + "\(option)")
                }
            } footer: {
                Text("details.repeat.hint", bundle: .module)
            }
            Section {
                NavigationLink(value: ItemDetailsPage.customRepeat) {
                    LabeledContent {
                        if state.repeats == .custom, let rule = state.repeatRule {
                            Text(RepeatRuleFormatting.title(rule))
                        }
                    } label: {
                        Text("repeat.custom", bundle: .module)
                    }
                }
                .accessibilityIdentifier(TasksIdentifiers.repeatCustom)
            }
        }
        .navigationTitle(Text("details.repeat", bundle: .module))
        .inlineNavigationTitle()
    }
}

// MARK: - Private
private extension RepeatPickerPage {

    var presets: [TaskRepeat] { [.never, .daily, .weekdays, .weekly, .monthly, .yearly] }

    /// A preset as it would repeat from the task's day: `Every week (Saturday)`, `Every month (on the 5th)`.
    func presetTitle(_ option: TaskRepeat) -> String {
        let title = WorkFormatting.repeatTitle(option)
        guard let day = state.date, let date = IsoDay.date(from: day) else { return title }
        let calendar = IsoDay.calendar
        let detail: String? = switch option {
        case .weekly:
            RepeatRuleFormatting.weekdayName(
                (calendar.component(.weekday, from: date) + 5) % 7 + 1,
                short: false,
                calendar: calendar,
                locale: .current
            )
        case .monthly:
            RepeatRuleFormatting.monthDayName(calendar.component(.day, from: date), locale: .current)
        case .yearly:
            date.formatted(Date.FormatStyle(calendar: calendar).day().month(.wide))
        default:
            nil
        }
        return detail.map { "\(title) (\($0))" } ?? title
    }
}

/// Waits for the choices of a picker, offers a retry when they could not be loaded, and shows `content` once there.
private struct ChoicesContent<Content: View>: View {

    // MARK: - Dependencies
    let phase: ChoicesPhase
    let retry: @MainActor () -> Void
    @ViewBuilder let content: () -> Content

    // MARK: - Body
    var body: some View {
        switch phase {
        case .idle, .loading:
            StatusView(.loading)
        case .failed:
            StatusView(.failure(message: Text(FailureKind.message(for: nil)), retry: retry))
        case .ready:
            content()
        }
    }
}

// MARK: - Preview
#Preview("Project picker") {
    NavigationStack {
        ProjectPickerPage(
            state: ItemDetailsState(
                phase: .content,
                project: ProjectRef(id: "b", title: "Painting", parentId: "a", ancestors: ["Renovation"]),
                choices: .ready,
                projectChoices: [
                    ProjectRef(id: "a", title: "Renovation", color: "#AF52DE"),
                    ProjectRef(id: "b", title: "Painting", parentId: "a", ancestors: ["Renovation"]),
                    ProjectRef(id: "c", title: "Kitchen", parentId: "b", ancestors: ["Renovation", "Painting"]),
                    ProjectRef(id: "d", title: "Painting")
                ]
            ),
            send: { _ in },
            pick: {}
        )
    }
}
