# SpendAnalyser

An offline-first, installable expense tracker web app. Log an expense in seconds, set budgets and see where your money goes. No account, no server: all data stays in the browser on your device.

Inspired by the "log it in one tap" idea of quick-entry trackers such as Tappy, with features drawn from fuller budgeting apps. It is an original app, not affiliated with any of them.

## Features

**Fast logging**
- Big keypad add screen with category grid, note and date (keyboard works too: digits, `.`, Backspace, Enter, Esc)
- Quick buttons: one tap logs a saved expense for today, with Undo
- Log without opening the app: `https://<your-site>/?add=4.5&cat=food&note=Coffee` logs instantly. Put it in an iPhone Shortcut (assign it to Back Tap or Siri) or an Android home-screen shortcut. `?add` alone opens the add screen
- Home-screen app shortcut "Add expense" when installed

**Tracking**
- Expenses and income, editable categories with emoji
- History grouped by day with search and type/category filters
- Recurring transactions (weekly, monthly, yearly) added automatically on their due date

**Budgets & insights**
- Monthly budget with safe-to-spend per day
- Per-category budgets with warning (80%) and over-budget colours
- Stats: category donut, daily spending bars, 6-month spend vs income trend, daily average, change vs last month, biggest expense

**Privacy & data**
- Optional 4–6 digit PIN lock (keeps casual eyes out; data itself is not encrypted)
- Export CSV, JSON backup/restore, CSV import (columns: Date, Type, Category, Amount, Note; Date as YYYY-MM-DD)
- 17 currencies, light/dark/system theme
- Works offline (service worker) and installs to the home screen (PWA)

## Run locally

Any static file server works, for example:

```powershell
python -m http.server 8765
```

Then open http://localhost:8765. Use **Settings → Load demo data** to try it with sample data.

## Deploy to GitHub Pages

1. Create an empty repository on GitHub.
2. Push this folder:
   ```powershell
   git remote add origin https://github.com/<you>/<repo>.git
   git push -u origin main
   ```
3. In the repository: **Settings → Pages → Build and deployment → Source: GitHub Actions**.
4. The workflow in `.github/workflows/pages.yml` deploys on every push to `main`. The site appears at `https://<you>.github.io/<repo>/`.

When you change files, bump `VERSION` in `sw.js` so installed copies pick up the update.

## Project layout

| File | Purpose |
| --- | --- |
| `index.html` | App shell, add sheet, lock screen |
| `styles.css` | Mobile-first styles, light/dark tokens |
| `app.js` | State, views, charts, import/export, PIN lock |
| `sw.js` | Offline cache |
| `manifest.webmanifest`, `icons/` | Install metadata and icons |
