<!-- File Description: What the front page of aideos is, how to work on it, how it is hosted, and where its pictures and typefaces come from. -->

# The front page

A scene in three.js that follows the scroll (the opening), then an ordinary page. Plain HTML, CSS and JavaScript; no framework.

```sh
npm --prefix editor run front         # work on it at http://localhost:3004/ (Studio links open http://localhost:3001/#films)
npm --prefix editor run build         # the Studio, first
npm --prefix editor run build:front   # editor/front/dist: the front page at /, the Studio at /studio/
```

- A local Studio shows this page too: its bare address and its logo lead to `/front/` (`editor/index.html`).
- `index.html` holds every word. `%STUDIO%` becomes the address of the Studio (`editor/vite.front.config.ts`).
- `src/opening.js` is the house and the frame loop; `src/page.js` is the page below it; `src/kit.js` is what they share.
- Without WebGL 2 or without script the page is a still picture with the same words (`styles/flat.css`).
- With reduced motion nothing plays by itself and the scene follows the scroll directly.
- The clips in `assets/film/` are fetched whole and then played, so jumping to a moment works on hosts without range requests.

## Where the pictures come from

Nothing here shows a person or a company logo.

| File | Origin |
| --- | --- |
| `film/both.mp4`, `f-1.jpg` to `f-4.jpg` | The example film "Why is the sky blue?", wide and tall side by side in one file, made with aideos |
| `film/sky.mp4`, `film/bigger.mp4`, `studio.jpg`, `booth.jpg` | The real Studio with that film, 26 December 2026 |
| `g-*.jpg` | Frames of six small films made with aideos; their drawings were made with Gemini in Antigravity |
| `card-1.jpg` to `card-4.jpg` | Made with Gemini in Antigravity for this page |
| `night.jpg`, `house.jpg`, `house-m.jpg`, `box.webp`, `film.webp`, `fly/` | Our own pictures, most of them stills of the scenes drawn in code here |
| The house, the crew, the goldfish and the reader | Drawn in code in `src/` |

Typefaces: Newsreader and Gochi Hand, latin subset, under the SIL Open Font License (texts beside the files).
