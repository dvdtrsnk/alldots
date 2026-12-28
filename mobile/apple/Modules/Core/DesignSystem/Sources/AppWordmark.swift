import SwiftUI

/// The full logo of the brand, whose mark stands for the A of Alldots, for a screen that opens with it. When such a
/// screen is the first one of a new window, the logo of the launch animation turns into this wordmark: their marks are
/// one matched geometry (see `LaunchLogoLink`), so the logo ends wherever the wordmark is laid out.
public struct AppWordmark: View {

    // MARK: - Dependencies
    @Environment(\.launchLogoLink)
    private var link

    // MARK: - Init
    public init() {}

    // MARK: - Body
    public var body: some View {
        WordmarkImage(width: Self.width)
            .opacity(link?.isLogoOnItsWay == true ? 0 : 1)
            .background {
                if let link { AppWordmarkSpace(place: .wordmark, width: Self.width, namespace: link.namespace) }
            }
            .background {
                GeometryReader { proxy in
                    let frame = proxy.frame(in: .global)
                    Color.clear.preference(
                        key: AppWordmarkDotKey.self,
                        value: WordmarkMeasures.dot(inWidth: frame.width).offsetBy(dx: frame.minX, dy: frame.minY)
                    )
                }
            }
            .accessibilityElement()
            .accessibilityLabel(Text(verbatim: "Alldots"))
    }

    private static let width: CGFloat = 260
}

// MARK: - Parts
/// The room of a wordmark `width` points wide, with the square of the whole icon around its mark as the source of
/// `place`. It draws nothing.
public struct AppWordmarkSpace: View {

    // MARK: - Dependencies
    private let place: LaunchLogoLink.Place
    private let width: CGFloat
    private let namespace: Namespace.ID

    // MARK: - Init
    public init(place: LaunchLogoLink.Place, width: CGFloat, namespace: Namespace.ID) {
        self.place = place
        self.width = width
        self.namespace = namespace
    }

    // MARK: - Body
    public var body: some View {
        let icon = WordmarkMeasures.icon(inWidth: width)
        Color.clear
            .frame(width: icon.width, height: icon.height)
            .matchedGeometryEffect(id: place, in: namespace)
            .position(x: icon.midX, y: icon.midY)
            .frame(width: width, height: WordmarkMeasures.height(forWidth: width))
    }
}

/// The letters after the mark, for a mark that is drawn on its own in the square of the whole icon, `iconSide` points
/// wide, which this view fills. They come out from behind the mark, from left to right, on the last part of the way of
/// `progress` from 0 to 1, when a mark that shrinks to its place meanwhile is nearly there.
public struct AppWordmarkLetters: View, @preconcurrency Animatable {

    // MARK: - Dependencies
    private let iconSide: CGFloat
    private var progress: CGFloat

    public var animatableData: CGFloat {
        get { progress }
        set { progress = newValue }
    }

    // MARK: - Init
    public init(iconSide: CGFloat, progress: CGFloat) {
        self.iconSide = iconSide
        self.progress = progress
    }

    // MARK: - Body
    public var body: some View {
        let width = WordmarkMeasures.width(forIconSide: iconSide)
        let icon = WordmarkMeasures.icon(inWidth: width)
        let hidden = 1 - max(progress - Self.start, 0) / (1 - Self.start)
        WordmarkImage(width: width)
            .mask {
                // The part of the picture after the mark.
                Rectangle().padding(.leading, width * WordmarkMeasures.lettersStart)
            }
            .offset(x: -width * 0.06 * hidden)
            .mask {
                LinearGradient(
                    stops: [.init(color: .black, location: 0.7), .init(color: .clear, location: 1)],
                    startPoint: .leading,
                    endPoint: .trailing
                )
                .frame(width: width * 1.5)
                .offset(x: width * (0.25 - 1.4 * hidden))
            }
            .position(x: width / 2 - icon.minX, y: WordmarkMeasures.height(forWidth: width) / 2 - icon.minY)
            .frame(width: iconSide, height: iconSide)
            .accessibilityHidden(true)
    }

    /// The progress at which the first letter begins to show.
    private static let start: CGFloat = 0.72
}

private struct WordmarkImage: View {

    let width: CGFloat

    var body: some View {
        Image(decorative: "AppWordmark", bundle: .module)
            .resizable()
            .frame(width: width, height: WordmarkMeasures.height(forWidth: width))
    }
}

/// Where the parts of the wordmark are, in the units of `assets/brand/wordmark/alldots-wordmark-on-light.svg`: a
/// picture of 667 by 152 in which the icon's 1024 units are drawn at a scale of 0.2339.
private enum WordmarkMeasures {

    private static let picture = CGSize(width: 667, height: 152)
    private static let icon = CGRect(x: -44.628, y: -42.997, width: 239.514, height: 239.514)
    /// The middle of the gap between the mark and the first letter, as a part of the width.
    static let lettersStart: CGFloat = 160 / 667

    static func height(forWidth width: CGFloat) -> CGFloat {
        width * picture.height / picture.width
    }

    static func width(forIconSide side: CGFloat) -> CGFloat {
        side * picture.width / icon.width
    }

    /// The square of the whole icon around the mark; it reaches out of the picture.
    static func icon(inWidth width: CGFloat) -> CGRect {
        let scale = width / picture.width
        return icon.applying(CGAffineTransform(scaleX: scale, y: scale))
    }

    /// The frame of the gold dot, which the icon has at (512, 698) with a radius of 73 of its 1024 units.
    static func dot(inWidth width: CGFloat) -> CGRect {
        let icon = icon(inWidth: width)
        let unit = icon.width / 1_024
        return CGRect(x: icon.minX + 439 * unit, y: icon.minY + 625 * unit, width: 146 * unit, height: 146 * unit)
    }
}

// MARK: - Link
/// What makes the logo of the launch animation and the shown `AppWordmark` one object: the namespace their geometry is
/// matched in, and whether the logo still stands for the wordmark, which is invisible until then.
public struct LaunchLogoLink: Equatable {

    /// The squares of the whole icon the logo takes one after the other: alone in the middle of the window, as the mark
    /// of a wordmark in the middle of the window, and as the mark of the screen's own wordmark.
    public enum Place: Hashable {

        case alone
        case spelled
        case wordmark
    }

    public let namespace: Namespace.ID
    public let isLogoOnItsWay: Bool

    public init(namespace: Namespace.ID, isLogoOnItsWay: Bool) {
        self.namespace = namespace
        self.isLogoOnItsWay = isLogoOnItsWay
    }
}

/// The frame of the gold dot in the `AppWordmark` the content shows, in global coordinates; nil when it shows none.
public struct AppWordmarkDotKey: PreferenceKey {

    public static let defaultValue: CGRect? = nil

    public static func reduce(value: inout CGRect?, nextValue: () -> CGRect?) {
        value = value ?? nextValue()
    }
}

// MARK: - Environment
extension EnvironmentValues {

    /// The link to the logo of the launch animation, `nil` where no launch animation covers the window.
    @Entry public var launchLogoLink: LaunchLogoLink?
}

// MARK: - Preview
#Preview("Light") {
    AppWordmark().padding().environment(\.colorScheme, .light)
}

#Preview("Dark") {
    AppWordmark().padding().background(.black).environment(\.colorScheme, .dark)
}
