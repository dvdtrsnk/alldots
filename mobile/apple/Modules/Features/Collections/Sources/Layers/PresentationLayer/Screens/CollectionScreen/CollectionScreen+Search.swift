import SwiftUI

// MARK: - Search
extension CollectionScreen {

    func openSearch() {
        withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.25), completionCriteria: .removed) {
            isSearching = true
        } completion: {
            if isSearching && !isClosingSearch { searchFocused = true }
        }
    }

    /// The system does not give the keyboard back to the search field when an opened result is popped.
    func returnToSearchField() {
        if isSearching && returnsToSearchField { searchFocused = true }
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
}
