# Van Brain

Caravan leveller, tow away alarm and reversing camera as a web app for two iPhones (van unit and cab display).

## Project card

| | |
|---|---|
| What | Static web app (no build step) on GitHub Pages. Leveller maths in `js/level-math.js`, alarm, PeerJS link, camera and an offline service worker (`sw.js`). |
| Rules | Loose under Gavin's global rule 4: run the full loop, stop only for red checks or destroying data. |
| Default branch | `main` |
| Test | `npm test`. CI: `.github/workflows/ci.yml` runs it plus a gitleaks secret scan on every PR and push to `main`. |
| Deploy | Merging to `main` deploys: GitHub Pages builds from `main` at the repo root. Bump `VERSION` in `sw.js` (`vb-YYYY-MM-DD-n`) by hand on every release that changes app files, or phones keep the old cache. |
| Live | https://singularity69.github.io/van-brain/. Verify: `curl -s -H "Cache-Control: no-cache" "https://singularity69.github.io/van-brain/sw.js?t=$(date +%s)" \| grep VERSION` shows the new version. |
| Who deploys | Claude, by merging to an up to date `main`. |
| Supabase | None |

More: README.md (how it works) and HANDOVER.md (setup and van test checklist).

## Hard rules

- No secrets in the code. The ntfy topic, PIN, pairing code and TURN details are entered on each phone and kept in its `localStorage`.
- The repo is public and everything at the root is served by Pages, so never commit anything private.
- Pre-commit secret scan: `git config core.hooksPath .githooks` once per clone. Never bypass it.
