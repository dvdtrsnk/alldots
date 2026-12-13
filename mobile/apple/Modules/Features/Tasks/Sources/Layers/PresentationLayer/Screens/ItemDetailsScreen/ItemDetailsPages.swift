import CoreKit
import DesignSystem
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

/// The projects to put the item in, or none.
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
                    Picker(selection: selection) {
                        Text("details.noProject", bundle: .module).tag(String?.none)
                        ForEach(state.projectChoices) { project in
                            Label {
                                Text(project.title)
                            } icon: {
                                Image(systemName: "square.fill")
                                    .foregroundStyle(Color(hex: project.color) ?? Color.secondary.opacity(0.4))
                            }
                            .tag(String?.some(project.id))
                        }
                    } label: {
                        Text("details.project", bundle: .module)
                    }
                    .pickerStyle(.inline)
                    .labelsHidden()
                } footer: {
                    Text(footerKey, bundle: .module)
                }
            }
        })
        .navigationTitle(Text("details.project", bundle: .module))
        .inlineNavigationTitle()
        .task { send(.loadChoices) }
    }
}

// MARK: - Private
private extension ProjectPickerPage {

    var footerKey: LocalizedStringKey {
        state.projectLink?.state == .inherited ? "details.project.hintLinked" : "details.project.hint"
    }

    /// Picking a project writes it and returns to the sheet.
    var selection: Binding<String?> {
        Binding(
            get: { state.project?.id },
            set: { id in
                send(.selectProject(id))
                pick()
            }
        )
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
                    ForEach(state.personChoices) { person in
                        let selected = state.people.contains { $0.id == person.id }
                        Button { send(.togglePerson(person.id)) } label: {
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
                } footer: {
                    Text(state.kind == .event ? "details.people.hintEvent" : "details.people.hint", bundle: .module)
                }
            }
        })
        .navigationTitle(Text("details.people", bundle: .module))
        .inlineNavigationTitle()
        .task { send(.loadChoices) }
    }
}

// MARK: - Private
private extension PeoplePickerPage {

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
