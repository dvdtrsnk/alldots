import CoreKit

/// A shell for tests and previews: it records what a page asked for and opens nothing. The navigator holds it weakly,
/// so the test keeps it.
@MainActor
public final class RecordingMacNavigator: MacNavigating {

    // MARK: - Call
    public enum Call: Equatable {

        case open(MacDestination, MacDisposition)
        case goBack
        case goForward
        case showPage(MacDestination)
        case leave
        case closePeek
        case showSemp(MacSempPlace?, about: [SempTarget])
        case create(MacQuickCreate)
        case endCreate
        case showSharing(projectId: String)
        case openSharedProject(id: String, spaceId: String, name: String?)
    }

    // MARK: - Properties
    public private(set) var calls: [Call] = []
    public var navigator: MacNavigator { MacNavigator(self) }

    // MARK: - Init
    public init() {}

    // MARK: - MacNavigating
    public func open(_ destination: MacDestination, _ disposition: MacDisposition) {
        calls.append(.open(destination, disposition))
    }

    public func showPage(_ destination: MacDestination) { calls.append(.showPage(destination)) }

    public func goBack() { calls.append(.goBack) }

    public func goForward() { calls.append(.goForward) }

    public func leave() { calls.append(.leave) }

    public func closePeek() { calls.append(.closePeek) }

    public func showSemp(_ place: MacSempPlace?, about objects: [SempTarget]) {
        calls.append(.showSemp(place, about: objects))
    }

    public func create(_ what: MacQuickCreate) { calls.append(.create(what)) }

    public func endCreate() { calls.append(.endCreate) }

    public func showSharing(projectId: String) { calls.append(.showSharing(projectId: projectId)) }

    public func openSharedProject(id: String, spaceId: String, name: String?) {
        calls.append(.openSharedProject(id: id, spaceId: spaceId, name: name))
    }
}
