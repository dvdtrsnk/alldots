import CoreKit
import SwiftUI

/// How an area gives its pages to the app: an enum `<Area>Pages` in its module. The app asks every area in turn and
/// shows the first answer, so an area never edits the app or another module to add a page.
@MainActor
public protocol MacAreaPages {

    /// The page of `destination`, or nil when it is another area's. The page is made anew for each place it opens in;
    /// what it owns (its `ScreenStore`s) belongs in `@StateObject`.
    static func view(for destination: MacDestination, models: any ScreenModelFactory) -> AnyView?

    /// The content of the quick create panel for `what`, or nil when it is another area's.
    static func quickCreate(_ what: MacQuickCreate, models: any ScreenModelFactory) -> AnyView?

    /// The sheet of the sharing of the project `projectId`, or nil when it is another area's.
    static func sharing(projectId: String, models: any ScreenModelFactory) -> AnyView?
}

// MARK: - Defaults
extension MacAreaPages {

    public static func quickCreate(_ what: MacQuickCreate, models: any ScreenModelFactory) -> AnyView? { nil }

    public static func sharing(projectId: String, models: any ScreenModelFactory) -> AnyView? { nil }
}

/// The pages of every area, over the screen models of the app.
@MainActor
public struct MacPageFactory {

    // MARK: - Properties
    public let models: any ScreenModelFactory
    private let areas: [any MacAreaPages.Type]

    // MARK: - Init
    public init(models: any ScreenModelFactory, areas: [any MacAreaPages.Type]) {
        self.models = models
        self.areas = areas
    }

    // MARK: - Methods
    /// The same pages for one window, which has what it gives to Semp for itself.
    public func forWindow() -> MacPageFactory { MacPageFactory(models: models.forWindow(), areas: areas) }

    public func view(for destination: MacDestination) -> AnyView? {
        for area in areas {
            if let page = area.view(for: destination, models: models) { return page }
        }
        return nil
    }

    public func quickCreate(_ what: MacQuickCreate) -> AnyView? {
        for area in areas {
            if let content = area.quickCreate(what, models: models) { return content }
        }
        return nil
    }

    public func sharing(projectId: String) -> AnyView? {
        for area in areas {
            if let sheet = area.sharing(projectId: projectId, models: models) { return sheet }
        }
        return nil
    }
}

// MARK: - Models of a tenant
extension ScreenModelFactory {

    /// The screen models over the data of the tenant `spaceId`: these ones for the person's own.
    public func content(in spaceId: String?) -> any ContentScreenModelFactory {
        guard let spaceId else { return self }
        return makeSpace(spaceId: spaceId)
    }
}

// MARK: - Environment
extension EnvironmentValues {

    @Entry public var macPages: MacPageFactory?
}

/// A page of any area inside another page, without its header: the event's page under the event's details. It is the
/// one way an area shows what another one renders.
public struct MacEmbeddedPage: View {

    // MARK: - Dependencies
    private let destination: MacDestination

    // MARK: - Init
    public init(_ destination: MacDestination) { self.destination = destination }

    // MARK: - Body
    public var body: some View { MacEmbeddedPlace(destination: destination).id(destination) }
}

/// The place of one destination, made anew with its context when the page inside another one changes.
private struct MacEmbeddedPlace: View {

    // MARK: - Dependencies
    private let destination: MacDestination
    @Environment(\.macPages)
    private var pages
    @StateObject private var context: MacPageContext

    // MARK: - Init
    init(destination: MacDestination) {
        self.destination = destination
        _context = StateObject(wrappedValue: MacPageContext(destination: destination, placement: .embedded))
    }

    // MARK: - Body
    var body: some View {
        if let pages {
            (pages.view(for: destination) ?? AnyView(MacPlaceholderPage(destination)))
                .environment(\.macPageContext, context)
                .environment(\.macPagePlacement, .embedded)
                .environment(\.contentModels, pages.models.content(in: destination.spaceId))
        }
    }
}
