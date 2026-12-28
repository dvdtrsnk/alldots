import CoreKit
import DesignSystem
import ItemMoves
import MacKit
import SwiftUI

// MARK: - Relations
extension ItemDetailsPage {

    @ViewBuilder var relationRows: some View {
        PropertyRow(title: "details.project", symbol: "folder", tint: .purple) { projectValue }
        if let parent = state.parent {
            PropertyRow(title: "details.parent", symbol: "arrow.turn.down.right", tint: .blue) {
                PropertyButton(identifier: MacTasksIdentifiers.detailsParent, action: {
                    navigator.follow(.item(kind: .task, id: parent.id, spaceId: spaceId), plain: .current)
                }, label: { Text(verbatim: parent.title).lineLimit(2) })
            }
        }
        if !state.hostEvents.isEmpty { hostRow }
        PropertyRow(title: "details.people", symbol: "person.2", tint: .teal) { peopleValue }
        if isEvent { companyRow }
    }

    // MARK: - Project
    @ViewBuilder private var projectValue: some View {
        let isMoving = state.move.preparing || state.move.working
        PropertyButton(
            isEmpty: state.project == nil, isReadOnly: !mayEdit, identifier: MacTasksIdentifiers.detailsProject,
            action: { openEditor = .project },
            label: {
                if let project = state.project {
                    ProjectDot(color: project.color)
                    ProjectName(name: project.title, isShared: project.isShared)
                } else {
                    Text("details.noProject", bundle: .module)
                }
            }
        )
        .disabled(isMoving)
        .help(state.project.map { ProjectPath.text($0.path) } ?? "")
        .macPopover(isPresented: isOpen(.project), width: 340) {
            DetailsProjectPicker(state: state, send: send) { openEditor = nil }
        }
        if isMoving { ProgressView().controlSize(.small) }
        if mayEdit, let link = state.projectLink, link.state != .derived {
            LinkPill(subject: .project, link: link, send: send)
        }
    }

    // MARK: - Assignees
    /// Whose task of a shared project it is.
    @ViewBuilder var assigneesRow: some View {
        if let spaceId, !isEvent {
            PropertyRow(title: "member.assignees.title", symbol: "person.crop.circle.badge.checkmark", tint: .teal) {
                PropertyButton(
                    isEmpty: state.assignees.isEmpty,
                    isReadOnly: !mayEdit,
                    identifier: MacTasksIdentifiers.detailsAssignees,
                    action: {
                        assigneesShown = state.assignees.map(\.userId)
                        openEditor = .assignees
                    },
                    label: {
                        PersonInitials(names: state.assignees.map(\.name)).accessibilityHidden(true)
                        Text(verbatim: MemberWords.line(state.assignees)).lineLimit(2)
                    }
                )
                .help(mayEdit ? Text("member.assignees.edit", bundle: .module) : Text(verbatim: ""))
                .macPopover(isPresented: isOpen(.assignees), width: 290) {
                    MemberPicker(spaceId: spaceId, chosen: assigneesShown, models: models) { ids in
                        openEditor = nil
                        send(.setAssignees(ids, shown: assigneesShown))
                    }
                }
            }
        }
    }

    // MARK: - People
    private var peopleValue: some View {
        HStack(alignment: .top, spacing: 2) {
            if !state.people.isEmpty {
                FlowRow { ForEach(state.people) { personButton($0) } }
            }
            if mayEdit {
                addPersonButton
            } else if state.people.isEmpty {
                Text("details.nobody", bundle: .module).foregroundStyle(.tertiary).padding(.horizontal, 7)
            }
            if mayEdit, let link = state.peopleLink, link.state != .derived {
                LinkPill(subject: .people, link: link, send: send)
            }
        }
        .padding(.vertical, 3)
    }

    private func personButton(_ person: EntityRef) -> some View {
        PropertyButton(identifier: MacTasksIdentifiers.detailsPersonPrefix + person.id, action: {
            navigator.follow(.collectionItem(id: person.id, databaseKey: "people", spaceId: spaceId), plain: .current)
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
                    navigator.follow(
                        .collectionItem(id: company.id, databaseKey: "companies", spaceId: spaceId),
                        plain: .current
                    )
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
                        navigator.follow(.item(kind: .event, id: event.id, spaceId: spaceId), plain: .current)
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
                FileRow(file: file, canRemove: mayEdit, open: {
                    navigator.follow(
                        .collectionItem(id: file.id, databaseKey: "files", spaceId: spaceId),
                        plain: .current
                    )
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
            .macButton(.quiet)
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
    let canRemove: Bool
    let open: () -> Void
    let remove: () -> Void
    @State private var isHovering = false

    var body: some View {
        HStack(spacing: 0) {
            Button(action: open) {
                HStack(spacing: 8) {
                    Image(systemName: "doc")
                        .font(.system(size: 12))
                        .foregroundStyle(.secondary)
                        .frame(width: 18)
                        .accessibilityHidden(true)
                    Text(verbatim: file.title).lineLimit(1).truncationMode(.middle)
                    Spacer(minLength: 0)
                }
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .help(file.title)
            .accessibilityIdentifier(MacTasksIdentifiers.filePrefix + file.id)
            if canRemove {
                Button(action: remove) { Image(systemName: "minus.circle") }
                    .macButton(.icon)
                    .opacity(isHovering ? 1 : 0)
                    .macHelp(Text(verbatim: String(
                        format: String(localized: "details.removeFile", bundle: .module), locale: .current, file.title
                    )))
                    .accessibilityIdentifier(MacTasksIdentifiers.fileRemovePrefix + file.id)
            }
        }
        .font(MacTypography.body)
        .padding(.leading, 6)
        .frame(height: 30)
        .macRow()
        .onHover { isHovering = $0 }
        .contextMenu {
            if canRemove {
                Button(role: .destructive, action: remove) { Text("details.invitees.remove", bundle: .module) }
            }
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
                own: state.ownPersonChoices.filter { ProjectPath.matches([$0.title], search: search) },
                ownHeading: BringText.ownHeading,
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
            .onChange(of: search) { _, text in send(.searchOwnPeople(text)) }
            .onDisappear { send(.searchOwnPeople("")) }
            Divider()
            HintText(text: Text(
                state.kind == .event ? "details.people.hintEvent" : "details.people.hint", bundle: .module
            ))
            .padding(12)
        }
    }
}
