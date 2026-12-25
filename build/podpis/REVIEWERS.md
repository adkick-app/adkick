# Building AdKick from this source package

Environment used for the release: Ubuntu 24.04 (GitHub Actions), Node.js 22, npm 10. No other tools are needed.

```
cd build
npm ci --ignore-scripts
. ../release.env            # exports DATA_BUDOWY (build date), SKLEP=1, OFFLINE=1
node update.mjs --force
```

The result is in `dist/firefox` and is identical to the submitted package. With `OFFLINE=1` nothing is downloaded:
the filter lists used for the release are in `build/lists/`, uBlock Origin resources in `build/vendor/`.

- `extension/` - hand-written add-on code (not minified, comments in Polish).
- `build/build.mjs` - turns filter lists into declarativeNetRequest rules, CSS and `scriptlets/*.js`.
- `scriptlets/main.js`, `scriptlets/isolated.js` - generated: uBlock Origin scriptlets (GPL-3.0) from `build/vendor/ubo-resources`
  plus a table "domain -> arguments" from the lists.
- `lib/extended-css.js` - copy of `@adguard/extended-css/dist/extended-css.min.js` from npm (GPL-3.0) unmodified, byte for byte (only the Chrome package changes one constant; build/firefox.mjs verifies the original).
- `build/firefox.mjs` - differences between the Chrome and Firefox packages.
