import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The projects in the sidebar: the pinned ones, then all of them as a tree, each with its subprojects under a
/// triangle. A project dragged onto another goes under it, and onto the heading to the top level.
struct MacSidebarProjects: View {

    // MARK: - Dependencies
    @ObservedObject var window: MacWindowModel
    let shell: MacShellModel
    @ObservedObject private var store: ScreenStore<CollectionState, CollectionAction, CollectionEffect>
    /// Holds the pinned projects, which `shell.content` reads.
    @ObservedObject private var overview: ScreenStore<OverviewState, OverviewAction, OverviewTarget>
    @ObservedObject private var preferences: MacShellPreferences
    @State private var isHeaderTargeted = false

    // MARK: - Init
    init(window: MacWindowModel, shell: MacShellModel) {
        self.window = window
        self.shell = shell
        store = shell.projects
        overview = shell.overview
        preferences = shell.preferences
    }

    // MARK: - Body
    var body: some View {
        let outline = ProjectOutline(sections: store.state.sections)
        VStack(alignment: .leading, spacing: 1) {
            pinned(outline)
            MacSidebarHeader(section: .projects, title: "sidebar.projects", preferences: preferences) {
                Button { window.create(.project()) } label: { Image(systemName: "plus") }
                    .macButton(.icon)
                    .macHelp(Text("project.new", bundle: .module))
                    .accessibilityIdentifier(MacShellIdentifiers.newProject)
            }
            .background {
                if isHeaderTargeted {
                    RoundedRectangle(cornerRadius: MacMetrics.Radius.row).fill(dropFill).padding(.top, 14)
                }
            }
            .dropDestination(for: MacSempDrag.self) { drags, _ in
                let moved = drags.compactMap(\.projectId)
                if !moved.isEmpty { shell.asksMove(in: window) }
                moved.forEach { store.send(.tree(.clearParent(projectId: $0))) }
                return true
            } isTargeted: { isHeaderTargeted = $0 }
            if !preferences.isCollapsed(.projects) { tree(outline) }
        }
    }
}

// MARK: - Subviews
private extension MacSidebarProjects {

    var dropFill: Color { Theme.Colors.appAccent.opacity(Theme.Opacity.selectedFill) }

    @ViewBuilder
    func pinned(_ outline: ProjectOutline) -> some View {
        let projects = shell.content?.projects ?? []
        if !projects.isEmpty {
            MacSidebarHeader(section: .pinned, title: "sidebar.pinned", preferences: preferences)
            if !preferences.isCollapsed(.pinned) {
                ForEach(projects) { project in
                    // A pinned project the list leaves out, as a closed one, still has its row.
                    let rows = outline.rows(from: [project.id]) { preferences.expanded.contains("pinned." + $0) }
                    if rows.isEmpty {
                        row(.init(node: .init(project), depth: 0, isExpanded: false), prefix: "pinned.")
                    } else {
                        ForEach(rows) { row($0, prefix: "pinned.") }
                    }
                }
            }
        }
    }

    @ViewBuilder
    func tree(_ outline: ProjectOutline) -> some View {
        MacSidebarItemRow(item: MacSidebarItem("allProjects", .allProjects), window: window)
        ForEach(outline.rows(from: outline.roots, isExpanded: preferences.expanded.contains)) {
            row($0, prefix: "")
        }
        if !store.state.unavailableProjects.isEmpty { unavailable }
        if outline.isEmpty, store.state.phase == .error {
            Button { store.send(.retry) } label: {
                // Two lines in most widths: the text of a system button with a shape stays on one.
                Text("sidebar.projects.failed", bundle: .module)
                    .font(MacTypography.caption)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.leading)
                    .padding(.horizontal, 8)
                    .frame(minHeight: 24)
                    .macRow()
            }
            .buttonStyle(.plain)
        }
    }

    /// Shared projects that could not be read are named, so that their absence is not taken for a loss.
    var unavailable: some View {
        let names = store.state.unavailableProjects.formatted(.list(type: .and))
        return Text("sidebar.projects.unavailable \(names)", bundle: .module)
            .font(MacTypography.caption)
            .foregroundStyle(.secondary)
            .padding(.horizontal, 8)
            .padding(.vertical, 2)
            .accessibilityIdentifier(MacShellIdentifiers.unavailableProjects)
    }

    func row(_ row: ProjectOutline.Row, prefix: String) -> some View {
        MacProjectRow(row: row, prefix: prefix, window: window, shell: shell, preferences: preferences)
    }
}

/// One project of the tree. Under the pointer its icon turns into the triangle that opens its subprojects, and the
/// buttons for its menu and a new subproject show.
private struct MacProjectRow: View {

    // MARK: - Dependencies
    let row: ProjectOutline.Row
    /// Tells the rows of the pinned projects from the tree's.
    let prefix: String
    @ObservedObject var window: MacWindowModel
    let shell: MacShellModel
    @ObservedObject var preferences: MacShellPreferences

    // MARK: - State
    @State private var isHovering = false
    @State private var isTargeted = false
    @State private var isRenaming = false
    @State private var title = ""
    /// The title the renaming began with.
    @State private var original = ""

    // MARK: - Body
    var body: some View {
        let isSelected = window.current.destination == destination
        Button {
            window.open(destination, MacDisposition.requested ?? .current)
        } label: {
            HStack(spacing: 6) {
                Color.clear.frame(width: 20, height: 20)
                Text(verbatim: name)
                    .font(MacTypography.body.weight(isSelected ? .semibold : .regular))
                    .lineLimit(1)
                // The name shortens before the mark does.
                if row.node.isShared { SharedProjectMark().fixedSize() }
                Spacer(minLength: 0)
                if isHovering { Color.clear.frame(width: 46) }
            }
            .padding(.leading, 6 + CGFloat(row.depth) * 14)
            .padding(.trailing, 4)
            .frame(height: MacMetrics.rowHeight)
            .macRow(isSelected: isSelected)
            .opacity(row.node.isQuiet ? Theme.Opacity.dimmed : 1)
        }
        .buttonStyle(.plain)
        .help(name)
        .overlay(alignment: .leading) { leading.padding(.leading, 6 + CGFloat(row.depth) * 14) }
        .overlay(alignment: .trailing) { if isHovering { trailing.padding(.trailing, 2) } }
        .background {
            if isTargeted {
                RoundedRectangle(cornerRadius: MacMetrics.Radius.row)
                    .fill(Theme.Colors.appAccent.opacity(Theme.Opacity.selectedFill))
            }
        }
        .onHover { isHovering = $0 }
        .contextMenu { menu }
        .sempDraggable(SempTarget(kind: .project, title: name, itemId: row.id, spaceId: row.node.spaceId))
        .dropDestination(for: MacSempDrag.self) { drags, _ in drop(drags) } isTargeted: { isTargeted = $0 }
        .task(id: isTargeted) { await openUnderDrag() }
        .macPopover(isPresented: $isRenaming, edge: .trailing, width: 260) { renameField }
        .accessibilityIdentifier(MacShellIdentifiers.projectPrefix + prefix + row.id)
        .modifier(MacProjectDisclosure(isExpanded: row.node.children.isEmpty ? nil : row.isExpanded, toggle: toggle))
    }
}

/// Opens and closes a project for VoiceOver, to which the triangle that shows under the pointer is no help.
private struct MacProjectDisclosure: ViewModifier {

    /// Nil for a project without subprojects.
    let isExpanded: Bool?
    let toggle: () -> Void

    func body(content: Content) -> some View {
        if let isExpanded {
            content
                .accessibilityValue(Text(isExpanded ? "sidebar.expanded" : "sidebar.collapsed", bundle: .module))
                .accessibilityAction(named: Text(isExpanded ? "sidebar.collapse" : "sidebar.expand", bundle: .module)) {
                    toggle()
                }
        } else {
            content
        }
    }
}

// MARK: - Subviews
private extension MacProjectRow {

    var destination: MacDestination { .project(id: row.id, spaceId: row.node.spaceId) }

    /// Where the person can only read, their own place of a shared project, its pin and leaving stay theirs.
    var canMove: Bool { !row.node.readOnly || row.node.isShared }

    var name: String {
        row.node.title.isEmpty ? String(localized: "project.untitled", bundle: .module) : row.node.title
    }

    @ViewBuilder var leading: some View {
        if !row.node.children.isEmpty, isHovering {
            Button { toggle() } label: {
                Image(systemName: "chevron.right")
                    .font(.system(size: 10, weight: .bold))
                    .rotationEffect(.degrees(row.isExpanded ? 90 : 0))
                    .foregroundStyle(.secondary)
                    .frame(width: 20, height: 20)
                    .background(
                        Color.primary.opacity(MacMetrics.Fill.hover), in: .rect(cornerRadius: MacMetrics.Radius.small)
                    )
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .macHelp(Text(row.isExpanded ? "sidebar.collapse" : "sidebar.expand", bundle: .module))
            .accessibilityIdentifier(MacShellIdentifiers.projectTogglePrefix + prefix + row.id)
        } else {
            MacPageIconView(
                MacPageIcon(symbol: "folder.fill", hex: MacPageIcon.project(color: row.node.color).hex),
                size: 20,
                style: .symbol
            )
            .opacity(row.node.isQuiet ? Theme.Opacity.dimmed : 1)
            .allowsHitTesting(false)
        }
    }

    var trailing: some View {
        HStack(spacing: 0) {
            Menu { menu } label: { Image(systemName: "ellipsis") }
                .menuStyle(.button)
                .menuIndicator(.hidden)
                .fixedSize()
                .macHelp(Text("project.more", bundle: .module))
            if !row.node.readOnly {
                Button { addSubproject() } label: { Image(systemName: "plus") }
                    .macHelp(Text("project.newSubproject", bundle: .module))
            }
        }
        .macButton(.rowIcon)
    }

    func startRenaming() {
        title = row.node.title
        original = title
        isRenaming = true
    }

    var renameField: some View {
        TextField(text: $title) { Text("project.name", bundle: .module) }
            .textFieldStyle(.roundedBorder)
            .onSubmit {
                isRenaming = false
                let new = title.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !new.isEmpty, new != row.node.title else { return }
                shell.projectEdits.rename(
                    row.id, in: row.node.spaceId, to: new, over: original == row.node.title ? nil : original
                )
            }
            .padding(10)
            .accessibilityIdentifier(MacShellIdentifiers.renameField)
    }

    @ViewBuilder var menu: some View {
        MacOpenActions(destination: destination, window: window)
        if !row.node.children.isEmpty {
            Button { toggle() } label: {
                Text(row.isExpanded ? "sidebar.collapse" : "sidebar.expand", bundle: .module)
            }
        }
        Divider()
        Button { window.showSharing(projectId: row.id) } label: { Text("project.share", bundle: .module) }
            .accessibilityIdentifier(MacShellIdentifiers.projectShare)
        if !row.node.readOnly {
            Button { addSubproject() } label: { Text("project.newSubproject", bundle: .module) }
            Button { startRenaming() } label: { Text("project.rename", bundle: .module) }
        }
        if !row.node.readOnly, let status = shell.projectStatus {
            Menu {
                ForEach(status.options, id: \.key) { option in
                    Toggle(isOn: Binding(
                        get: { row.node.status == option.key },
                        set: { _ in shell.projectEdits.setStatus(row.id, in: row.node.spaceId, option.key) }
                    )) { Text(verbatim: option.label) }
                }
            } label: {
                Text("project.status", bundle: .module)
            }
            .disabled(!status.isEditable)
        }
        let isPinned = shell.content?.projects.contains { $0.id == row.id } ?? false
        Button { shell.projectEdits.setPinned(row.id, in: row.node.spaceId, !isPinned) } label: {
            Text(isPinned ? "project.unpin" : "project.pin", bundle: .module)
        }
        if canMove {
            Divider()
            Button {
                shell.projects.send(.tree(.openMovePicker(projectId: row.id)))
                // Without the list of the projects there is nothing to choose from.
                window.movingProjectId = shell.projects.currentState.tree?.picker?.projectId
            } label: {
                Text("project.moveUnder", bundle: .module)
            }
            .disabled(shell.projects.state.tree == nil)
            if row.node.hasParent {
                Button {
                    shell.asksMove(in: window)
                    shell.projects.send(.tree(.clearParent(projectId: row.id)))
                } label: {
                    Text("project.topLevel", bundle: .module)
                }
            }
            Divider()
            Button(role: .destructive) {
                shell.projectEdits.trash(row.id, in: row.node.spaceId, title: name)
            } label: {
                Text("project.trash", bundle: .module)
            }
        }
    }
}

// MARK: - Actions
private extension MacProjectRow {

    func toggle() {
        withAnimation(MacMetrics.animation) { preferences.toggleExpanded(prefix + row.id) }
    }

    func addSubproject() {
        preferences.expand(prefix + row.id)
        window.create(.project(parentId: row.id, spaceId: row.node.spaceId))
    }

    /// The shared tree decides whether a project may go here and tells why not.
    func drop(_ drags: [MacSempDrag]) -> Bool {
        // Let go of on its own row, the project was only picked up.
        let moved = drags.compactMap(\.projectId).filter { $0 != row.id }
        if !moved.isEmpty { shell.asksMove(in: window) }
        moved.forEach { shell.projects.send(.tree(.move(projectId: $0, parentId: row.id))) }
        if !moved.isEmpty { preferences.expand(prefix + row.id) }
        return !moved.isEmpty
    }

    /// A drag that rests on a closed project opens it, to be dropped on a project below.
    func openUnderDrag() async {
        guard isTargeted, !row.isExpanded, !row.node.children.isEmpty else { return }
        guard (try? await Task.sleep(for: .milliseconds(700))) != nil else { return }
        toggle()
    }
}

// MARK: - Drag
extension MacSempDrag {

    /// The project the drag carries.
    var projectId: String? { target.kind == .project ? target.itemId : nil }
}

// MARK: - Pinned
private extension ProjectOutline.Node {

    /// Whether the row is drawn back: the project is closed, or shown only for the ones below it.
    var isQuiet: Bool { isDimmed || isClosed }

    init(_ project: OverviewProject) {
        self.init(
            id: project.id, title: project.name, color: project.color, status: project.status, isDimmed: false,
            isClosed: project.closed, hasParent: false, spaceId: project.spaceId, isShared: project.isShared,
            readOnly: false
        )
    }
}
