# Bikry logo

Orange shopping-bag B monogram with a custom vector wordmark. Brand orange: `#FF5C00`. All SVG lettering is outlined and requires no fonts.

| File | Use |
|---|---|
| `bikry-logo.svg` / `.png` | Dark lettering, for light backgrounds |
| `bikry-logo-dark.svg` / `.png` | White lettering, for dark backgrounds |
| `bikry-icon.svg` / `.png` | Standalone monogram |
| `og.png` | Open Graph / Twitter card, 1200 × 630 |
| `preview.png` | Presentation on a dark background |

Served from `/logo/`. Wordmarks are 1800 × 576 and the icon is 1024 × 1024, both
on transparent backgrounds — the art keeps transparent padding, so size a
wordmark by aspect ratio rather than assuming the visible mark fills its box.

`app/icon.png` is a copy of the monogram at the path Next.js uses for the
favicon; it has to sit beside `app/`, so it cannot point into `public/`.
