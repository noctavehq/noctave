# Desk walkthrough videos

`scene.html?desk=weekend|recall|freeze|lien&brand=Noctave` plays one animated walkthrough at 1280×720.
Every figure comes from `engine/data/demo.json`. The page sets `document.title = "DONE"` when it ends.

To re-render (for example after a rename):

1. Serve the project root (`python3 -m http.server 5944`).
2. Record each desk with Playwright `recordVideo` at 1280×720 until the title is `DONE`.
3. Encode: `ffmpeg -ss 0.7 -i in.webm -vf fps=30 -c:v libx264 -crf 22 -preset slow -pix_fmt yuv420p -movflags +faststart -an assets/tutorials/<desk>.mp4`
4. Poster: `ffmpeg -ss 2 -i assets/tutorials/<desk>.mp4 -frames:v 1 -q:v 3 assets/tutorials/<desk>.jpg`
