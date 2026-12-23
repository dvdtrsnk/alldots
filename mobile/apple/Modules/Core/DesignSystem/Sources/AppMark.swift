import SwiftUI

/// The letter of the app icon with its gold dot, `side` points square, for a screen that opens with the logo. When such
/// a screen is the first one of a new window, the logo of the launch animation turns into this mark: both are one
/// matched geometry (see `LaunchLogoLink`), so the logo ends wherever the mark is laid out, even when it moves.
public struct AppMark: View {

    // MARK: - Dependencies
    private let side: CGFloat
    @Environment(\.launchLogoLink)
    private var link

    // MARK: - Init
    public init(side: CGFloat = 112) {
        self.side = side
    }

    // MARK: - Body
    public var body: some View {
        Image(decorative: "AppMark", bundle: .module)
            .resizable()
            .frame(width: side, height: side)
            .opacity(link?.isLogoOnItsWay == true ? 0 : 1)
            .background {
                if let link {
                    Color.clear
                        .frame(width: side * Self.iconShare, height: side * Self.iconShare)
                        .matchedGeometryEffect(id: LaunchLogoLink.Place.mark, in: link.namespace)
                }
            }
            .preference(key: ShowsAppMarkKey.self, value: true)
    }

    /// The side of the whole icon against the part of it the image shows: 680 of its 1024 units, from its middle.
    private static let iconShare: CGFloat = 1_024 / 680
}

// MARK: - Link
/// What makes the logo of the launch animation and the shown `AppMark` one object: the namespace their geometry is
/// matched in, and whether the logo still stands for the mark, which is invisible until then.
public struct LaunchLogoLink: Equatable {

    /// The squares of the whole icon the logo can take: the middle of the window, then the mark of the screen.
    public enum Place: Hashable {

        case middle
        case mark
    }

    public let namespace: Namespace.ID
    public let isLogoOnItsWay: Bool

    public init(namespace: Namespace.ID, isLogoOnItsWay: Bool) {
        self.namespace = namespace
        self.isLogoOnItsWay = isLogoOnItsWay
    }
}

/// Whether the content shows an `AppMark`.
public struct ShowsAppMarkKey: PreferenceKey {

    public static let defaultValue = false

    public static func reduce(value: inout Bool, nextValue: () -> Bool) {
        value = value || nextValue()
    }
}

// MARK: - Environment
extension EnvironmentValues {

    /// The link to the logo of the launch animation, `nil` where no launch animation covers the window.
    @Entry public var launchLogoLink: LaunchLogoLink?
}

// MARK: - Preview
#Preview("Light") {
    AppMark().padding().environment(\.colorScheme, .light)
}

#Preview("Dark") {
    AppMark().padding().background(.black).environment(\.colorScheme, .dark)
}
