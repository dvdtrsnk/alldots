import SwiftUI

/// The end of a list that has more: the next page is asked for while it is in sight, page after page until the list
/// reaches out of it, and after a page that did not come, again in a while.
struct LoadMoreRow: View {

    // MARK: - Dependencies
    /// How many items the list shows, which tells a page that came from one that did not.
    let count: Int
    let isLoading: Bool
    let load: () -> Void

    // MARK: - State
    @State private var asked: Int?

    // MARK: - Properties
    private static let pause = Duration.seconds(3)

    // MARK: - Body
    var body: some View {
        ProgressView()
            .controlSize(.small)
            .opacity(isLoading ? 1 : 0)
            .task(id: Moment(count: count, isLoading: isLoading)) {
                guard !isLoading else { return }
                if asked == count { try? await Task.sleep(for: Self.pause) }
                while !Task.isCancelled {
                    asked = count
                    load()
                    // A list that was busy with another read took no notice.
                    try? await Task.sleep(for: Self.pause)
                }
            }
    }

    // MARK: - Moment
    private struct Moment: Equatable {

        let count: Int
        let isLoading: Bool
    }
}
