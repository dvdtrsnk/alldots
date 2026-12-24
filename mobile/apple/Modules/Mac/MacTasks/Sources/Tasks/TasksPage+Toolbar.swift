import CoreKit
import DesignSystem
import MacKit
import SwiftUI

// MARK: - Toolbar
extension TasksPage {

    /// The three lists with the number of open tasks, and under them what narrows the list, each part removable.
    var toolbar: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 2) {
                ForEach(TasksTab.allCases, id: \.self) { tab in
                    TasksTabButton(tab: tab, isSelected: tab == shownTab) { select(tab) }
                }
                Spacer(minLength: 8)
                if state.phase == .content {
                    Text(verbatim: TasksWords.openCount(state.openCount))
                        .font(MacTypography.caption)
                        .foregroundStyle(.tertiary)
                        .contentTransition(.numericText())
                        .animation(motion, value: state.openCount)
                        .accessibilityIdentifier(MacTasksIdentifiers.openCount)
                }
            }
            if state.filterActive { chips }
        }
        .padding(.top, 4)
        .padding(.bottom, 8)
        .modifier(TasksColumn(isNarrow: isNarrow))
    }

    private var chips: some View {
        HStack(spacing: 6) {
            if let id = state.projectId {
                let project = state.projectOptions.first { $0.id == id }
                FilterChipButton(
                    title: project?.title ?? String(localized: "tasks.filter.project", bundle: .module),
                    detail: onlyThisProject,
                    identifier: MacTasksIdentifiers.chipProject,
                    remove: { narrow(.setProject(nil)) },
                    icon: { ProjectDot(color: project?.color) }
                )
            }
            if state.flaggedOnly {
                FilterChipButton(
                    title: String(localized: "tasks.chip.flagged", bundle: .module),
                    identifier: MacTasksIdentifiers.chipFlagged,
                    remove: { narrow(.setFlaggedOnly(false)) },
                    icon: { Image(systemName: "flag.fill").font(.system(size: 10)).foregroundStyle(.orange) }
                )
            }
            if state.habitsOnly {
                FilterChipButton(
                    title: String(localized: "tasks.chip.habits", bundle: .module),
                    identifier: MacTasksIdentifiers.chipHabits,
                    remove: { narrow(.setHabitsOnly(false)) },
                    icon: { Image(systemName: "flame.fill").font(.system(size: 10)).foregroundStyle(.orange) }
                )
            }
            Button { narrow(.clearFilters) } label: { Text("tasks.clearFilters", bundle: .module) }
                .buttonStyle(.macQuiet)
                .accessibilityIdentifier(MacTasksIdentifiers.clearFilters)
        }
    }

    private var onlyThisProject: String? {
        state.includeSubprojects ? nil : String(localized: "tasks.filter.onlyThis", bundle: .module)
    }

    // MARK: - Header
    @ViewBuilder var headerActions: some View {
        if isSearching { searchField }
        if !isSearching {
            Button { openSearch() } label: { Image(systemName: "magnifyingglass") }
                .macHelp(Text("tasks.search", bundle: .module))
                .accessibilityIdentifier(MacTasksIdentifiers.search)
        }
        Button {
            commit()
            isFiltering = true
        } label: {
            Image(systemName: "line.3.horizontal.decrease")
                .foregroundStyle(state.filterActive ? AnyShapeStyle(Theme.Colors.appAccent) : AnyShapeStyle(.secondary))
        }
        .macHelp(Text("tasks.filter.add", bundle: .module))
        .accessibilityIdentifier(MacTasksIdentifiers.filter)
        .macPopover(isPresented: $isFiltering, width: 340) { TasksFilterView(store: store) }
        Button { beginNew() } label: { Image(systemName: "plus") }
            .macHelp(Text("tasks.add", bundle: .module))
            .accessibilityIdentifier(MacTasksIdentifiers.add)
    }

    @ViewBuilder var headerMenu: some View {
        Toggle(isOn: showsDone) { Text("tasks.showDone", bundle: .module) }
        Divider()
        Button { store.send(.refresh) } label: { Text("tasks.refresh", bundle: .module) }
    }

    var showsDone: Binding<Bool> {
        Binding(
            get: { !state.hideDone },
            set: { if $0 == state.hideDone { narrow(.toggleHideDone) } }
        )
    }

    private var searchField: some View {
        HStack(spacing: 6) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 11))
                .foregroundStyle(.secondary)
                .accessibilityHidden(true)
            WritingField(
                text: $query,
                placeholder: String(localized: "tasks.search", bundle: .module),
                isFocused: $searchHasFocus,
                keys: .init(
                    onReturn: { searchHasFocus = false },
                    onEscape: closeSearch,
                    onArrow: { step in
                        guard step > 0 else { return true }
                        searchHasFocus = false
                        cursor.select(rowIds.first)
                        return true
                    }
                ),
                identifier: MacTasksIdentifiers.searchField
            )
            Button { closeSearch() } label: {
                Image(systemName: "xmark.circle.fill").font(.system(size: 11)).foregroundStyle(.tertiary)
            }
            .buttonStyle(.plain)
            .macHelp(Text("tasks.search.close", bundle: .module))
            .accessibilityIdentifier(MacTasksIdentifiers.searchClose)
        }
        .padding(.horizontal, 8)
        .frame(width: isNarrow ? 150 : 210, height: 26)
        .background(Color.primary.opacity(MacMetrics.Fill.hover), in: .rect(cornerRadius: MacMetrics.Radius.small))
        .onChange(of: query) { _, text in store.send(.search(text)) }
    }

    func openSearch() {
        commit()
        isSearching = true
        searchHasFocus = true
    }

    func closeSearch() {
        query = ""
        store.send(.search(""))
        searchHasFocus = false
        isSearching = false
    }

    // MARK: - Tabs
    var shownTab: TasksTab { pendingTab ?? state.tab }

    func select(_ tab: TasksTab) {
        commit()
        guard tab != shownTab else { return }
        pendingTab = tab
        cursor.clear()
        store.send(.selectTab(tab))
        scroll.scrollTo(edge: .top)
    }
}

/// The column of the list: as wide as text reads well, in the middle of a wide window.
struct TasksColumn: ViewModifier {

    let isNarrow: Bool

    func body(content: Content) -> some View {
        content
            .frame(maxWidth: 820, alignment: .leading)
            .padding(.horizontal, isNarrow ? 14 : 32)
            .frame(maxWidth: .infinity)
    }
}

/// One of the lists over the page.
private struct TasksTabButton: View {

    let tab: TasksTab
    let isSelected: Bool
    let select: () -> Void

    var body: some View {
        Button(action: select) {
            Text(verbatim: tab.title)
                .font(.system(size: 13, weight: isSelected ? .semibold : .medium))
                .foregroundStyle(isSelected ? Color.primary : .secondary)
                .padding(.horizontal, 10)
                .frame(height: 28)
                .macRow(isSelected: isSelected)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
        .accessibilityIdentifier(MacTasksIdentifiers.tabPrefix + tab.identifier)
    }
}

/// A part of the filter with a button that takes it away.
private struct FilterChipButton<Icon: View>: View {

    let title: String
    var detail: String?
    let identifier: String
    let remove: () -> Void
    @ViewBuilder let icon: Icon

    var body: some View {
        Button(action: remove) {
            HStack(spacing: 5) {
                icon
                Text(verbatim: title).lineLimit(1).widthCapped(220)
                if let detail { Text(verbatim: "· " + detail).foregroundStyle(.secondary) }
                Image(systemName: "xmark").font(.system(size: 8, weight: .bold)).foregroundStyle(.secondary)
            }
            .font(MacTypography.caption)
            .padding(.horizontal, 8)
            .frame(height: 22)
            .background(Color.primary.opacity(0.05), in: .capsule)
            .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .help(Text("tasks.chip.remove", bundle: .module))
        .accessibilityIdentifier(identifier)
    }
}

/// The popover that narrows the list: to a project, with or without its subprojects, to the important tasks and to
/// those of habits.
struct TasksFilterView: View {

    // MARK: - Dependencies
    @ObservedObject var store: TasksStore

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            LocalProjectPicker(
                none: ProjectChoice(
                    nil,
                    title: String(localized: "tasks.filter.allProjects", bundle: .module),
                    count: store.state.projectAllCount
                ),
                projects: store.state.projectOptions.map { ProjectChoice($0, showsCount: true) },
                isPicked: { $0 == store.state.projectId },
                pick: { store.send(.setProject($0)) }
            )
            Divider()
            VStack(alignment: .leading, spacing: 1) {
                if store.state.projectId != nil {
                    choice("folder", "tasks.filter.onlyThis", MacTasksIdentifiers.filterOnlyThis, isOn: onlyThis)
                }
                choice("flag", "tasks.filter.flagged", MacTasksIdentifiers.filterFlagged, isOn: Binding(
                    get: { store.state.flaggedOnly }, set: { store.send(.setFlaggedOnly($0)) }
                ))
                if store.state.habitsEnabled {
                    choice("flame", "tasks.filter.habits", MacTasksIdentifiers.filterHabits, isOn: Binding(
                        get: { store.state.habitsOnly }, set: { store.send(.setHabitsOnly($0)) }
                    ))
                }
                if store.state.filterActive {
                    PopoverRow(
                        identifier: MacTasksIdentifiers.filterClear,
                        action: { store.send(.clearFilters) },
                        label: {
                            PopoverSymbol(name: "xmark.circle", tint: Theme.Colors.destructive)
                            Text("tasks.clearFilters", bundle: .module).foregroundStyle(Theme.Colors.destructive)
                        }
                    )
                }
            }
            .padding(6)
        }
    }

    private var onlyThis: Binding<Bool> {
        OnlyThisProjectSwitch.binding(includeSubprojects: store.state.includeSubprojects) {
            store.send(.setIncludeSubprojects($0))
        }
    }

    private func choice(
        _ symbol: String,
        _ title: LocalizedStringKey,
        _ identifier: String,
        isOn: Binding<Bool>
    ) -> some View {
        PopoverRow(
            isPicked: isOn.wrappedValue,
            identifier: identifier,
            action: { isOn.wrappedValue.toggle() },
            label: {
                PopoverSymbol(name: symbol)
                Text(title, bundle: .module)
            }
        )
    }
}
