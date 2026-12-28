import Foundation

/// Opens an app by the first of its links that the system accepts.
@MainActor
enum AppLinkOpening {

    /// Hands `links` to `attempt` one at a time, in order, and goes on to the next one only when the system refused the
    /// one before. When every link is refused, or there is none, nothing opens and the person stays where they are.
    static func open(
        _ links: [URL],
        attempt: @escaping (URL, @escaping @MainActor (Bool) -> Void) -> Void
    ) {
        guard let first = links.first else { return }
        attempt(first) { accepted in
            if !accepted { open(Array(links.dropFirst()), attempt: attempt) }
        }
    }
}
