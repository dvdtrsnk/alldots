# Alldots brand manual

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="cover/alldots-cover-dark.png">
    <img src="cover/alldots-cover-light.png" alt="Alldots" width="100%">
  </picture>
</p>

What the Alldots brand means, what it looks like and how to use it. Read it before you put the logo or the name
anywhere, choose a color, or make anything that people will recognize as Alldots. The files are in this directory.

**In short**

- The name is **Alldots**: one word, one capital.
- The logo is an **A** of two legs that lean on each other, with a gold dot between them.
- Use a file from this directory. Never redraw, recolor or retype the logo.
- On a light background use `on-light`, on a dark one `on-dark`.
- The background is quiet: warm paper in the light, near black in the dark. The dark app icon is neutral black, never blue.
- Gold is rare. It marks the one thing that matters now.

## The idea

A day leaves dots everywhere: a meeting, a message, a night's sleep, a habit, a thought. Each one sits in an app of its
own and says little alone. Alldots keeps them all in one place and connects them, and the connections are what helps a
person decide what to do next.

The logo says the same thing with three shapes:

| Part                            | What it stands for                                                                                            |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Two legs                        | Two parts of a life. Neither would stand alone; leaning on each other, they hold.                             |
| The front leg over the back one | A connection, not a merger. The parts touch at the top and each keeps its own color.                          |
| The gold dot                    | The dot you are at now: today, this moment, the next step. It is also the crossbar that makes the shape an A. |
| The whole                       | An **A**, the first letter of the name, so the logo can take its place in the wordmark.                       |

### What we believe

These are the principles to decide by when this manual has no answer.

1. **Connect, don't collect.** Something new earns its place by what it connects to.
2. **Calm first.** The app is opened in the morning, late at night and on bad days. Nothing shouts, blinks or hurries.
3. **One point of attention.** A screen or a picture has one gold dot, not five.
4. **The person decides.** Alldots suggests and the person confirms. We never claim to know someone better than they do.
5. **Paper, not a dashboard.** The model is a good diary: light, space, ink, and only then technology.

## Where it came from

The project began as **Semprec**, "semper record": a memory that works on its own. Its mark was the Japanese
reference sign _kome-jirushi_ (※), a cross with four dots around it. In November 2026 it was renamed to
**Alldots**. The name now speaks of dots, and the old mark had nothing to connect them.

The new logo was designed in December 2026 by David Třešňák together with Claude, in seven rounds. What we learned on
the way explains the rules below:

- **Ten directions first.** The one that held was _connecting dots_: it is the name, and it is what the app does.
- **Not a toy.** Soft, glossy versions were pleasant and said nothing. The mark needed the structure of a letter.
- **Not too curved.** With strongly bent legs the A was gone. The legs are straight with a slight swell, close to a
  long ellipse, and readability wins over softness.
- **One joint.** The front leg used to lie on top of the back one like a stick. Now both share one outline at the top,
  so the pair reads as one letter.
- **A bigger dot.** A small dot disappeared at the size of a home screen icon.
- **Not astrology.** The first launch animation connected the dots like a constellation and looked like a horoscope.
  The dots now come from dotted paper, and only for a moment.
- **No blue in the dark.** A navy background looked foreign among other dark icons, so it is the system's black.

## The logo

### Wordmark

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="wordmark/alldots-wordmark-on-dark.svg">
    <img src="wordmark/alldots-wordmark-on-light.svg" alt="Alldots" width="420">
  </picture>
</p>

The full logo: the mark takes the place of the A and the letters _lldots_ follow. This is the default wherever someone
may not know Alldots yet: a website, a document, a presentation, a store page.

The letters are outlines, so no font is needed. The mark stands on the baseline and is a little taller than the letters.
Never put the mark in front of a complete "Alldots": that reads as "A Alldots".

### Mark

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="mark/alldots-mark-on-dark.svg">
    <img src="mark/alldots-mark-on-light.svg" alt="Alldots" width="110">
  </picture>
</p>

The A alone. Use it where the name is already present or there is no room for it: an avatar, a favicon, a corner of a
slide.

### App icon

| Light                                                                                  | Dark                                                                                 |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| <img src="icon/alldots-icon-light.png" alt="App icon in light appearance" width="160"> | <img src="icon/alldots-icon-dark.png" alt="App icon in dark appearance" width="160"> |

The files in `icon/` are **pictures of the icon** for a website, a presentation or a document. They have no Liquid Glass
and no build uses them. The icon of the Apple apps is
[`AppIcon.icon`](../../mobile/apple/Projects/App/Resources/AppIcon.icon), edited in Icon Composer; the Android one is
`ic_launcher_*.xml` in `mobile/android/app/src/main/res/drawable/`.

### Which file

| Background                              | Wordmark                                      | Mark                                  |
| --------------------------------------- | --------------------------------------------- | ------------------------------------- |
| White, paper, any light and quiet color | `wordmark/alldots-wordmark-on-light`          | `mark/alldots-mark-on-light`          |
| Black, night, any dark and quiet color  | `wordmark/alldots-wordmark-on-dark`           | `mark/alldots-mark-on-dark`           |
| One-color print, engraving, a stamp     | `wordmark/alldots-wordmark-black`             | `mark/alldots-mark-black`             |
| A photo, a strong color, blue or gold   | `wordmark/alldots-wordmark-white` or `-black` | `mark/alldots-mark-white` or `-black` |

SVG is the master. The PNG files have a transparent background and are for places that take no SVG; make another size
from the SVG, not by enlarging a PNG. In the one-color files a gap separates the legs, because a color cannot.

### Space and size

<img src="guide/clear-space.svg" alt="Clear space around the wordmark: one gold dot on every side" width="460">

- Keep at least **one gold dot** of empty space on every side of the logo. More is better.
- Smallest wordmark: **18 px** high on a screen, **5 mm** in print. Smallest mark: **16 px**, **4 mm**.
- Below these sizes use the mark instead of the wordmark, or no logo.

### Don't

- Change the colors, swap the legs, or put the blue leg on a dark background. On dark the front leg is white.
- Move, remove or multiply the gold dot.
- Rotate, stretch, outline or mirror the logo, or add a glow, a shadow or a 3D effect to it.
- Set the name in another font and call it the logo.
- Put the color version on a photo, on blue or on gold.
- Use the logo as a pattern, a bullet or a loading spinner.
- Use the old mark, the cross with four dots, or the name Semprec.

## Color

<img src="guide/palette.svg" alt="The Alldots palette" width="100%">

### Logo

Each part has a gradient from top to bottom. The first color is at the top.

| Part                    | On light              | On dark               |
| ----------------------- | --------------------- | --------------------- |
| Back leg                | `#E6CD99` → `#BF9A57` | `#C9AE78` → `#8F7341` |
| Front leg               | `#23659F` → `#123C64` | `#FFFFFF` → `#DCE6F0` |
| Dot                     | `#DDAE4F` → `#A97822` | `#F0CF8C` → `#C9993F` |
| Letters of the wordmark | `#17406B`             | `#F5F5F3`             |

### Background

|                                          | Light                           | Dark                                                                                         |
| ---------------------------------------- | ------------------------------- | -------------------------------------------------------------------------------------------- |
| Page                                     | `#F9F8F5`, warm paper           | `#0C0D0F`, night                                                                             |
| Haze at the top of a page, left to right | `#C8D7E8`, `#DFE0DB`, `#EDE6D8` | `#18222F`, `#1D2026`, `#27231D`                                                              |
| App icon                                 | `#FBFAF7` → `#E4E3DD`           | the system's black (`system-dark` in Icon Composer), about `#1F1F1F` → `#0F0F0F` in pictures |

The haze belongs to the app's paper and to large quiet areas such as the cover. The app icon does not have it.

### What the colors do

- **Ink blue** is for action and text: buttons, links, a selection, headings.
- **Gold** is for now: today's date, the current moment. It is never a button and never a warning.
- **Sand** is a companion of gold. It fills and decorates and carries no meaning.
- **Paper and night** are most of every picture. As a guide, nine tenths background and ink, one tenth sand, a touch of
  gold.

In the Apple apps, colors come from `Theme` in the DesignSystem module, not from this page: `Theme.Colors.appAccent`
(`#164A78`, dark `#4A82BA`) for the blue and `Theme.Colors.today` (`#B08D45`, dark `#D6B36B`) for the gold.

### Contrast

Body text needs a contrast of 4.5 : 1, large text and symbols 3 : 1.

| Color     | On paper | Use it for               |
| --------- | -------- | ------------------------ |
| `#17406B` | 10.0 : 1 | any text                 |
| `#23659F` | 5.8 : 1  | any text                 |
| `#A97822` | 3.7 : 1  | large text, symbols      |
| `#8A6A2C` | 4.7 : 1  | gold text in small sizes |
| `#BF9A57` | 2.5 : 1  | shapes only, never text  |

| Color     | On night | Use it for          |
| --------- | -------- | ------------------- |
| `#F5F5F3` | 17.8 : 1 | any text            |
| `#F0CF8C` | 13.0 : 1 | any text            |
| `#C9AE78` | 9.1 : 1  | any text            |
| `#8F7341` | 4.4 : 1  | large text, symbols |

Never let color alone carry a meaning. Today's date is gold _and_ marked by its shape or a label.

## Typography

| Where                                                            | Font                                                                   |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Wordmark                                                         | Figtree Bold (700), as outlines                                        |
| Headings of brand material: website, cover, presentation, poster | Figtree 600 or 700, slightly tightened (−0.01 to −0.02 em)             |
| Text of brand material                                           | Figtree 400 or 500, line height 1.5                                    |
| Inside the apps                                                  | the system font: San Francisco on Apple, the system default on Android |

[Figtree](https://github.com/erikdkennedy/figtree) is in `fonts/` as a variable font (300–900) for the web, under the SIL
Open Font License (`fonts/OFL.txt`). Czech needs both files: `latin-ext` holds letters such as ř, š and ě. To install it
on a computer, download it from [Google Fonts](https://fonts.google.com/specimen/Figtree). The apps do not bundle it:
an app that is used all day should read like the device it runs on.

```css
@font-face {
  font-family: "Figtree";
  src: url("fonts/figtree-latin-wght-normal.woff2") format("woff2");
  font-weight: 300 900;
  font-display: swap;
}
@font-face {
  font-family: "Figtree";
  src: url("fonts/figtree-latin-ext-wght-normal.woff2") format("woff2");
  font-weight: 300 900;
  font-display: swap;
  unicode-range: U+0100-02BA, U+1E00-1E9F;
}
```

## Graphic language

- **Paper.** The background of brand material is the app's own gradient and nothing else: a soft blue haze at the top
  left and warm sand at the top right that fade into the page. The colors are above; the original is `PaperPattern` in
  the DesignSystem module. On a wide picture let the haze run longer, so that no horizontal edge shows.
- **Grain.** The covers have a fine paper grain: dots of 0.7 pt, about one for every 9 square points, black on light and
  white on dark, 2 to 7 % opaque. You feel it more than you see it. In the apps only the
  launch screen and the sign-in screen have a grain, a stronger one and the same on both (`PaperGrain` in the
  DesignSystem module).
- **No pattern of dots.** The name and the logo already speak of dots. A background with a grid of dots, or with any
  other pattern, is too much. Dotted paper belongs to the launch animation only, where it lasts about a second.
- **Shapes.** Rounded and slightly swollen, like the legs. No sharp corners and no thin outlines.
- **Connecting.** When something has to be linked, draw one simple stroke through real dots. No webs, no stars, no
  constellations, no glowing nodes: that is the look of astrology and of AI clichés.
- **Photos.** Real places in natural light, warm rather than cold. No stock offices and no robots.

## Motion

The launch animation is the model for all brand motion (`mobile/apple/Projects/App/Sources/Launch/`, with the timing in
`LaunchTimeline.swift`):

1. The gold dot is there from the first frame and **never moves** while the logo is drawn.
2. Dotted paper comes out around it, and nine dots grow.
3. One stroke connects them into the A, and the legs fill behind it.
4. After 1.8 s the logo is finished and makes way for the content.
5. When the first screen shows the wordmark, as the sign-in does, the finished logo turns into it: the letters come out
   of the mark, and the whole wordmark goes to its place on the screen.
6. When the first screen has Semp's button in its tab bar, as the app has on an iPhone once someone is signed in, the
   letter fades and the gold dot goes to that button. It takes the size and the color of the button's own dot on the
   way, because gold is never a button. The dot of the sign-in screen's wordmark goes the same way when someone signs in.

Movement is short, soft and has a purpose. It happens once, without sound or haptics, and never keeps anyone waiting:
the logo stays longer only while there is nothing to show. With reduced motion the logo only fades in and out.

## Name and voice

- Write **Alldots**. Not All Dots, AllDots, ALLDOTS or alldots. Lowercase is only for technical names such as a package,
  a path or a domain.
- Don't translate the name. In Czech it stays the same in every case: _v Alldots_, _aplikace Alldots_.
- For a screen reader the logo is "Alldots", not "logo" or "A lldots".
- One sentence about it: **Alldots is a personal life-organization system.**

Alldots speaks like a calm friend who has the overview: briefly, plainly, to one person.

| Write                               | Don't write                      |
| ----------------------------------- | -------------------------------- |
| Three things for today.             | You have 3 pending tasks!        |
| You slept less than usual.          | Warning: poor sleep score.       |
| This could not be saved. Try again. | Oops! Something went wrong 😢    |
| Move it to tomorrow?                | We rescheduled your day for you. |

No guilt, no exclamation marks, no streaks to be afraid of, no superlatives. Say what happened and what can be done.
Texts inside the apps also follow the localization rules of the `canonical-keys` skill.

## Changing the brand

The logo exists in several places, because each platform draws it in its own format. A change of its shape or color is
one pull request that changes all of them:

| Place                                                                             | What it holds                                              |
| --------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `assets/brand/`                                                                   | wordmark, mark, pictures of the icon, cover, this manual   |
| `mobile/apple/Projects/App/Resources/AppIcon.icon`                                | the icon of the Apple apps: outlines and colors            |
| `mobile/apple/Projects/App/Sources/Launch/LaunchLetter.swift`, `LaunchLogo.swift` | the outline and the colors of the launch animation         |
| `mobile/apple/Projects/App/Resources/Launch.xcassets`                             | the gold dot, the paper and the grain of the launch screen |
| `mobile/apple/Modules/Core/DesignSystem/Resources/Mark.xcassets`                  | the wordmark of the Apple apps, made from the PNG here     |
| `mobile/android/app/src/main/res/drawable/ic_launcher_*.xml`                      | the Android icon and its one-color version                 |

`AppIcon.icon` is the reference for the shape and the colors of the mark. If two places differ, it is right.

### Before you finish

- [ ] The logo comes from a file of this directory and is not changed.
- [ ] The version matches the background, and there is one gold dot of space around it.
- [ ] It is readable at the size it is used at, in light and in dark.
- [ ] There is one gold accent, not several.
- [ ] Text has enough contrast.
- [ ] The name is written Alldots.
