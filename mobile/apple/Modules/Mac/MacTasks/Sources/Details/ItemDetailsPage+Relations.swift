import CoreKit
import DesignSystem
import MacKit
import SwiftUI

// MARK: - Relations
extension ItemDetailsPage {

    @ViewBuilder var relationRows: some View {
        PropertyRow(title: "details.project", symbol: "folder", tint: .purple) { projectValue }
        if let parent = state.parent {
            PropertyRow(title: "details.parent", symbol: "arrow.turn.down.right", tint: .blue) {
                PropertyButton(identifier: MacTasksIdentifiers.detailsParent, action: {
                    navigator.follow(.item(kind: .task, id: parent.id), plain: .current)
                }, label: { Text(verbatim: parent.title).lineLimit(2) })
            }
        }
        if !state.hostEvents.isEmpty { hostRow }
        PropertyRow(title: "details.people", symbol: "person.2", tint: .teal) { peopleValue }
        if isEvent { companyRow }
    }

    // MARK: - Project
    @ViewBuilder private var projectValue: some View {
        PropertyButton(isEmpty: state.project == nil, identifier: MacTasksIdentifiers.detailsProject, action: {
            openEditor = .project
        }, label: {
            if let project = state.project {
                ProjectDot(color: project.color)
                Text(verbatim: project.title).lineLimit(1)
            } else {
                Text("details.noProject", bundle: .module)
            }
        })
        .help(state.project.map { ProjectPath.text($0.path) } ?? "")
        .macPopover(isPresented: isOpen(.project), width: 340) { projectPicker }
        if let link = state.projectLink, link.state != .derived {
            LinkPill(subject: .project, link: link, send: send)
        }
    }

    private var projectPicker: some View {
        ChoicesGate(phase: state.choices, retry: { send(.loadChoices) }, content: {
            VStack(alignment: .leading, spacing: 0) {
                ProjectPicker(
                    search: Binding(
                        get: { session.store.currentState.projectSearch },
                        set: { send(.searchProjects($0)) }
                    ),
                    choices: projectChoices,
                    isPicked: { $0 == state.project?.id },
                    pick: { id in
                        send(.selectProject(id))
                        openEditor = nil
                    }
                )
                if let projectHint {
                    Divider()
                    HintText(text: Text(projectHint, bundle: .module)).padding(12)
                }
            }
        })
        .task { send(.loadChoices) }
        .onDisappear { send(.searchProjects("")) }
    }

    /// What picking a project brings besides the project itself.
    private var projectHint: LocalizedStringKey? {
        if state.projectLink?.state == .inherited { return "details.project.hintLinked" }
        return isEvent ? "details.project.hint" : nil
    }

    private var projectChoices: [ProjectChoice] {
        let projects = state.projectChoices.map { ProjectChoice($0) }
        guard state.projectSearch.isEmpty else { return projects }
        return [ProjectChoice(nil, title: String(localized: "details.noProject", bundle: .module))] + projects
    }

    // MARK: - People
    private var peopleValue: some View {
        HStack(alignment: .top, spacing: 2) {
            if !state.people.isEmpty {
                FlowRow { ForEach(state.people) { personButton($0) } }
            }
            addPersonButton
            if let link = state.peopleLink, link.state != .derived {
                LinkPill(subject: .people, link: link, send: send)
            }
        }
        .padding(.vertical, 3)
    }

    private func personButton(_ person: EntityRef) -> some View {
        PropertyButton(identifier: MacTasksIdentifiers.detailsPersonPrefix + person.id, action: {
            navigator.follow(.collectionItem(id: person.id, databaseKey: "people"), plain: .current)
        }, label: {
            PersonAvatar(name: person.title, color: person.color, size: 18)
            Text(verbatim: person.title).lineLimit(1)
        })
    }

    private var addPersonButton: some View {
        PropertyButton(isEmpty: true, identifier: MacTasksIdentifiers.detailsPeople, action: {
            openEditor = .people
        }, label: {
            if state.people.isEmpty {
                Text("details.nobody", bundle: .module)
            } else {
                Image(systemName: "plus").font(.system(size: 11, weight: .medium))
            }
        })
        .macHelp(Text("details.people", bundle: .module))
        .macPopover(isPresented: isOpen(.people), width: 290) {
            ChoicesGate(phase: state.choices, retry: { send(.loadChoices) }, content: {
                PeoplePicker(state: state, send: send)
            })
            .task { send(.loadChoices) }
        }
    }

    private var companyRow: some View {
        PropertyRow(title: "details.company", symbol: "building.2", tint: .indigo) {
            if let company = state.company {
                PropertyButton(identifier: MacTasksIdentifiers.detailsCompany, action: {
                    navigator.follow(.collectionItem(id: company.id, databaseKey: "companies"), plain: .current)
                }, label: { Text(verbatim: company.title).lineLimit(1) })
            } else {
                Text("details.noCompany", bundle: .module).foregroundStyle(.tertiary).padding(.horizontal, 7)
            }
            LinkPill(subject: .company, link: ValueLink(state: .derived))
        }
    }

    // MARK: - Host event
    private var hostRow: some View {
        PropertyRow(title: "details.host", symbol: "calendar", tint: .red) {
            FlowRow {
                ForEach(state.hostEvents) { event in
                    PropertyButton(identifier: MacTasksIdentifiers.detailsHostPrefix + event.id, action: {
                        navigator.follow(.item(kind: .event, id: event.id), plain: .current)
                    }, label: { Text(verbatim: event.title).lineLimit(1) })
                }
            }
            .help(Text("details.inEvent.hint", bundle: .module))
        }
    }
}

// MARK: - Below the properties
extension ItemDetailsPage {

    var filesSection: some View {
        VStack(alignment: .leading, spacing: 0) {
            DetailSectionHeader(title: Text("details.files", bundle: .module), trailing: { EmptyView() })
            ForEach(state.files) { file in
                FileRow(file: file, open: {
                    navigator.follow(.collectionItem(id: file.id, databaseKey: "files"), plain: .current)
                }, remove: { send(.removeFile(file.id)) })
            }
        }
        .padding(.top, 20)
    }

    /// A quiet way to the history of the task: the calendar is where its days are seen.
    var historySection: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button { showsHistory.toggle() } label: {
                HStack(spacing: 5) {
                    Image(systemName: "chevron.right")
                        .font(.system(size: 9, weight: .semibold))
                        .rotationEffect(.degrees(showsHistory ? 90 : 0))
                    Text("details.history", bundle: .module)
                }
            }
            .buttonStyle(.macQuiet)
            .padding(.leading, -6)
            .accessibilityIdentifier(MacTasksIdentifiers.historyButton)
            if showsHistory {
                ForEach(Array(state.history.enumerated()), id: \.offset) { _, entry in
                    HStack(spacing: 8) {
                        Image(systemName: HistoryWords.symbol(for: entry.kind))
                            .font(.system(size: 11))
                            .foregroundStyle(HistoryWords.tint(for: entry.kind))
                            .frame(width: 16)
                            .accessibilityHidden(true)
                        Text(verbatim: HistoryWords.text(for: entry))
                    }
                    .font(MacTypography.body)
                    .foregroundStyle(.secondary)
                    .frame(minHeight: 24)
                }
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier(MacTasksIdentifiers.history)
            }
        }
        .padding(.top, 20)
    }
}

/// An attachment: a click opens the file, the button under the pointer takes it off the item.
private struct FileRow: View {

    let file: EntityRef
    let open: () -> Void
    let remove: () -> Void
    @State private var isHovering = false

    var body: some View {
        HStack(spacing: 0) {
            Button(action: open) {
                HStack(spacing: 8) {
                    Image(systemName: "doc").font(.system(size: 12)).foregroundStyle(.secondary).frame(width: 18)
                    Text(verbatim: file.title).lineLimit(1).truncationMode(.middle)
                    Spacer(minLength: 0)
                }
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .help(file.title)
            .accessibilityIdentifier(MacTasksIdentifiers.filePrefix + file.id)
            Button(action: remove) { Image(systemName: "minus.circle") }
                .buttonStyle(.macIcon)
                .opacity(isHovering ? 1 : 0)
                .macHelp(Text(verbatim: String(
                    format: String(localized: "details.removeFile", bundle: .module), locale: .current, file.title
                )))
                .accessibilityIdentifier(MacTasksIdentifiers.fileRemovePrefix + file.id)
        }
        .font(MacTypography.body)
        .padding(.leading, 6)
        .frame(height: 30)
        .macRow()
        .onHover { isHovering = $0 }
        .contextMenu {
            Button(role: .destructive, action: remove) { Text("details.invitees.remove", bundle: .module) }
        }
    }
}

// MARK: - Pickers
/// Waits for the choices of a picker, offers a retry when they could not be loaded, and shows `content` once there.
struct ChoicesGate<Content: View>: View {

    // MARK: - Dependencies
    let phase: ChoicesPhase
    let retry: @MainActor () -> Void
    @ViewBuilder let content: Content

    // MARK: - Body
    var body: some View {
        switch phase {
        case .idle, .loading: MacStatusView(.loading).frame(height: 160)
        case .failed: MacStatusView(.failure(nil, retry: retry)).frame(height: 180)
        case .ready: content
        }
    }
}

/// The people of a task or an event: a click adds or removes each.
private struct PeoplePicker: View {

    let state: ItemDetailsState
    let send: (ItemDetailsAction) -> Void
    @State private var search = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            SearchPicker(
                search: $search,
                prompt: String(localized: "details.people.search", bundle: .module),
                items: state.personChoices.filter { ProjectPath.matches([$0.title], search: search) },
                emptyText: Text("invitees.empty", bundle: .module),
                fieldIdentifier: MacTasksIdentifiers.peopleSearch,
                rowIdentifier: { MacTasksIdentifiers.personRowPrefix + $0.id },
                isPicked: { person in state.people.contains { $0.id == person.id } },
                pick: { send(.togglePerson($0.id)) },
                label: { person in
                    PersonAvatar(name: person.title, color: person.color, size: 18)
                    Text(verbatim: person.title).lineLimit(1)
                }
            )
            Divider()
            HintText(text: Text(
                state.kind == .event ? "details.people.hintEvent" : "details.people.hint", bundle: .module
            ))
            .padding(12)
        }
    }
}

/// The initials of a person in a circle of their colour.
struct PersonAvatar: View {

    // MARK: - Dependencies
    let name: String
    var color: String?
    let size: CGFloat

    // MARK: - Body
    var body: some View {
        Text(verbatim: AttendanceFormatting.initials(name: name, address: nil))
            .font(.system(size: size * 0.42, weight: .semibold))
            .foregroundStyle(.white)
            .frame(width: size, height: size)
            .background(Color(macHex: color) ?? Color.gray, in: .circle)
            .accessibilityHidden(true)
    }
}
