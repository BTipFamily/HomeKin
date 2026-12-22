import localFont from 'next/font/local'

// The site's fonts, kept in the repo so a build never has to reach Google
// Fonts: next/font/google downloads them on every build, and a failed download
// fails the build ("next/font/google queries have exactly one entry").
//
// These are the files Google Fonts serves, each a variable font cut down to one
// character set. The accented sets cover names like Łukasz or Nguyễn. They are
// separate, not preloaded, and limited by unicode-range, so a browser fetches
// one only when a page has such a letter. globals.css lists them ahead of the
// main font, whose Arial or Times fallback would otherwise supply the letter.
//
// The two accented sets repeat their unicode-range because next/font reads
// these options at build time and accepts only literals.
//
// Licences: OFL-Geist.txt and OFL-Playfair-Display.txt.

const geistSans = localFont({
  src: './geist-latin.woff2',
  weight: '100 900',
  variable: '--font-geist-sans',
})

const geistSansExt = localFont({
  src: './geist-latin-ext.woff2',
  weight: '100 900',
  variable: '--font-geist-sans-ext',
  preload: false,
  adjustFontFallback: false,
  declarations: [
    {
      prop: 'unicode-range',
      value:
        'U+100-2BA,U+2BD-2C5,U+2C7-2CC,U+2CE-2D7,U+2DD-2FF,U+304,U+308,U+329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C4,U+2113,U+2C60-2C7F,U+A720-A7FF',
    },
  ],
})

const geistSansVietnamese = localFont({
  src: './geist-vietnamese.woff2',
  weight: '100 900',
  variable: '--font-geist-sans-vietnamese',
  preload: false,
  adjustFontFallback: false,
  declarations: [
    {
      prop: 'unicode-range',
      value:
        'U+102-103,U+110-111,U+128-129,U+168-169,U+1A0-1A1,U+1AF-1B0,U+300-301,U+303-304,U+308-309,U+323,U+329,U+1EA0-1EF9,U+20AB',
    },
  ],
})

// Codes and column names only, so no accented sets.
const geistMono = localFont({
  src: './geist-mono-latin.woff2',
  weight: '100 900',
  variable: '--font-geist-mono',
})

// Headings only — see the h1/h2/h3 rule in globals.css. The site uses semibold
// and bold; the range keeps a lighter heading from rendering thinner than that.
const playfair = localFont({
  src: './playfair-display-latin.woff2',
  weight: '600 700',
  variable: '--font-playfair',
  adjustFontFallback: 'Times New Roman',
})

const playfairExt = localFont({
  src: './playfair-display-latin-ext.woff2',
  weight: '600 700',
  variable: '--font-playfair-ext',
  preload: false,
  adjustFontFallback: false,
  declarations: [
    {
      prop: 'unicode-range',
      value:
        'U+100-2BA,U+2BD-2C5,U+2C7-2CC,U+2CE-2D7,U+2DD-2FF,U+304,U+308,U+329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C4,U+2113,U+2C60-2C7F,U+A720-A7FF',
    },
  ],
})

const playfairVietnamese = localFont({
  src: './playfair-display-vietnamese.woff2',
  weight: '600 700',
  variable: '--font-playfair-vietnamese',
  preload: false,
  adjustFontFallback: false,
  declarations: [
    {
      prop: 'unicode-range',
      value:
        'U+102-103,U+110-111,U+128-129,U+168-169,U+1A0-1A1,U+1AF-1B0,U+300-301,U+303-304,U+308-309,U+323,U+329,U+1EA0-1EF9,U+20AB',
    },
  ],
})

/** Defines every font variable globals.css uses. Goes on <html>. */
export const fontVariables = [
  geistSans,
  geistSansExt,
  geistSansVietnamese,
  geistMono,
  playfair,
  playfairExt,
  playfairVietnamese,
]
  .map((font) => font.variable)
  .join(' ')
