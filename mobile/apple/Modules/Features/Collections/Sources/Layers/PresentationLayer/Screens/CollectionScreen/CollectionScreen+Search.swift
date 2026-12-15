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
