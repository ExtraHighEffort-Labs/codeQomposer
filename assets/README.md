# Brand icons

`codeqomposer/app-icon.svg` is the codeQomposer icon. The other files in `codeqomposer/` are its checked-in exports: the desktop PNG and Windows ICO, and the web favicons and app icons.

`scripts/lib/brand-assets.ts` maps every release channel and the development server build to these files. `apps/web/public` carries a copy of the web set, so update both together.

The Android artwork in `apps/mobile/assets` is checked in separately.
