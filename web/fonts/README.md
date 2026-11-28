# Local Arabic fonts

`NotoSansArabic.ttf` is the unmodified Noto Sans Arabic variable font from
[Google Fonts](https://github.com/google/fonts/tree/main/ofl/notosansarabic), downloaded on 2026-10-01.
It covers Arabic and Latin text used by server-generated report PDFs. `OFL.txt` retains the SIL Open Font License.
The TTF stays unchanged for PDF generation (844,676 bytes; SHA-256
`63111b5b2e074dd48cc67692e0a2726d86ee94c1c37fe8598257b7b4e87e869e`).
It ships with the application so PDF rendering never requests a font from a third party.
Unsupported characters cause an explicit PDF error; Excel and HTML preserve their full text.

The website is English only and loads no web font from this folder. The subset of this font that its Arabic pages used
(`NotoSansArabic-subset.woff2`) was removed with them on 2026-11-23.
