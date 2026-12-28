import DesignSystem
import SwiftUI

// MARK: - Search
extension TasksScreen {

    func openSearch() {
        withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.25), completionCriteria: .removed) {
            isSearching = true
        } completion: {
            if isSearching && !isClosingSearch { searchFocused = true }
        }
    }

    func closeSearch() {
        isClosingSearch = true
        query = ""
        searchFocused = false
        if !isKeyboardVisible { finishClosingSearch() }
    }

    func finishClosingSearch() {
        withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.25)) {
            isSearching = false
            isClosingSearch = false
        }
    }

    /// The list is dimmed under the open search field until something is typed.
    var isDimmed: Bool { isSearching && query.isEmpty && !isClosingSearch }

    /// The search field above the keyboard while searching, otherwise the task deleted last, offered back for a moment.
    @ViewBuilder var bottomBar: some View {
        if isSearching {
            FloatingSearchBar(
                query: $query,
                focus: $searchFocused,
                isClosing: isClosingSearch,
                placeholder: String(localized: "tasks.search", bundle: .module),
                clearLabel: Text("tasks.search.clear", bundle: .module),
                closeLabel: Text("tasks.search.close", bundle: .module),
                fieldIdentifier: TasksIdentifiers.searchField,
                closeIdentifier: TasksIdentifiers.closeSearch,
                submit: { viewModel.send(.search(query)) },
                close: closeSearch
            )
            .padding(.bottom, keyboardLift)
            .transition(.opacity)
        } else {
            undoBar
        }
    }
}
