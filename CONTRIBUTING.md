# Contributing

```bash
npm install
npm test          # compiles, then unit and end-to-end tests (builds dist/ first)
npm run build
npm run validate
```

- Commit the rebuilt `dist/` with source changes; CI checks it.
- No runtime dependencies without a strong reason.
- Any change to triggers, file access or published content needs a test.
- Never commit keys, even test ones that look real.
