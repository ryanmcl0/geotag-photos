# Language course app

The shell of a private language course: a phone app without an app store. It opens from a home-screen icon, works without internet and plays every recording.
Only the shell is in this repo. The course itself (words, phrases, translations, recordings, notes) is private and is not here; `.gitignore` keeps it out.

- `page/template.html`: the page. One language or all three together ("All 3"). Topics, search, ticks, flashcards, a listening quiz, "Play them all". `page/build.js`, `merge.js` and `fin.js` put the private course into it.
- `site/`: the app. `app.js` and `app.css` are added to the page: tabs at the bottom, saving for offline, reopening where you were. `sw.js` keeps it on the phone. `build.mjs` makes `site/public/`.
- `site/src/index.js`: a Cloudflare Worker that checks one password before it serves any file. Without a password set it refuses everyone.
- `site/password.sh` sets or changes the password. `site/deploy.sh` puts a new version online; phones update by themselves the next time they are online, and fetch only recordings that changed.
- `site/gate.sh <address>` attacks the password check. `site/app.test.mjs` uses the app like a phone, also with the server switched off.
- `make.sh` rebuilds everything into `out/` and runs all tests.

Needs `node`, `uv`, `ffmpeg`, `wrangler` and Google Chrome on a Mac.
