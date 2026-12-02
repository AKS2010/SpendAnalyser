# SpendAnalyser

An offline-first, installable personal-finance web app. Log an expense in seconds, track accounts, budgets and savings goals, and optionally sync across devices with end-to-end encryption.

Inspired by the "log it in one tap" idea of quick-entry trackers such as Tappy, with features drawn from fuller budgeting apps. It is an original app, not affiliated with any of them.

**Live:** https://aks2010.github.io/SpendAnalyser/

## Features

**Fast logging**
- Keypad add screen with categories, account, note, date, receipt photo and optional household member
- Quick buttons: one tap logs a saved expense for today, with Undo
- Log without opening the app: `…/?add=4.5&cat=food&note=Coffee` (optional `&account=<id>&type=income`). Use it in an iPhone Shortcut (Back Tap, Siri) or an Android home-screen shortcut

**Monthly dashboard**
- Income, expenses, net savings and savings rate, each compared with the previous month
- Net cash flow for cash and bank accounts, and net worth
- Budget status, categories nearing their limit, bills and card payments due in the next 7 days

**Category analytics**
- Spending donut, category table (this month, last month, change, 6-month average)
- 12-month trend per category, daily spending, 6-month income/spending/savings trend
- Spending by account and by household member; custom categories

**Budgets & goals**
- Monthly total and per-category limits with utilisation %
- Alerts at 50%, 80% and 100% (in-app, plus device notifications if enabled)
- Carry-forward: unused or overspent category budget rolls into the next month
- Annual budgets (total and per category) with year-to-date pace
- Savings goals, tracked manually or linked to a savings account, with the monthly amount needed to hit the deadline

**Accounts**
- Bank, cash, savings, investment, other assets, credit cards and loans
- Transfers between accounts, never counted as income or spending
- Linked categories: logging an **Investments** or **Savings** expense from your main account automatically moves the money into your investment or savings account, so it raises that balance instead of counting as spending. Link any category to any account under Settings → Categories; earlier expenses can be converted in one step
- Credit cards: balance owed, limit utilisation, payment due date
- Loans: outstanding principal, EMI, estimated months remaining
- Net worth = assets − liabilities, with a 6-month history

**Transactions**
- Search and filter by type, category, account and date range (presets or custom)
- Bulk edit: change category, account or date, or delete many at once
- Export CSV and Excel (.xlsx with transactions, monthly summary, categories and accounts sheets)
- Receipt photos (compressed, stored on the device, synced if sync is on)
- Bank statement import: any CSV, with column mapping, date/decimal format detection, duplicate skipping, and categories learned from your earlier transactions
- Recurring transactions (weekly, monthly, yearly) that either add themselves or remind you to confirm

**Privacy & data**
- Everything is stored on the device in IndexedDB and works offline
- Optional PIN lock
- Backups as JSON, optionally encrypted with a passphrase (AES-256-GCM)
- Optional cloud sync, end-to-end encrypted (see below)

## Cloud sync (optional)

Sync uses a free [Supabase](https://supabase.com) project as the server. Each change is encrypted on the device with a key derived from your **sync passphrase** (PBKDF2 + AES-256-GCM) before upload. The server stores only ciphertext, and Row Level Security means each account can only reach its own rows. Conflicts are resolved per record: the most recent edit wins, and deletions sync too. Recurring transactions use deterministic ids, so two devices never create the same one twice.

### Setup (about 5 minutes, once)

1. Create a free project at supabase.com.
2. In the project: **SQL Editor → New query**, paste [`supabase/schema.sql`](supabase/schema.sql), and click **Run**.
3. Optional: **Authentication → Sign In / Providers → Email** — turn off "Confirm email" if you don't want a confirmation step.
4. **Project Settings → API**: copy the **Project URL** and the **anon public** key.
5. In the app: **Settings (⚙️) → Cloud sync**, paste both, then **Create account**.
6. Choose a sync passphrase (10+ characters). On every other device: same URL, key, email, password and passphrase.

The anon key is designed to be public; your data is protected by sign-in, Row Level Security and encryption. **The sync passphrase cannot be recovered.** If you lose it, your devices keep their local data but can't read the cloud copy.

**Household sharing:** sign in with the same account and passphrase on each family member's device, add members under Settings, and tag spending with **Who**.

## Run locally

```powershell
python -m http.server 8765
```

Open http://localhost:8765, then **Settings → Load demo data** to explore.

To try sync without a Supabase project, run the local mock server (`node tools/mock-supabase.mjs`) and use `http://127.0.0.1:54321` with any anon key of 20+ characters. Open the app on `localhost` and on `127.0.0.1` to simulate two devices.

## Tests

The financial calculations live in `src/calc.js`, separate from the UI, and are tested independently:

```powershell
node --test tests/*.test.js
```

The tests cover total income and expenses (no floating-point drift), net savings, savings rate, budget utilisation, alert thresholds, carry-forward, annual budgets, calendar-month boundaries, recurring generation without duplicates (including month-end and leap years), account balances, transfers, linked categories, net worth, cash flow, loan amortisation, goal progress, sync conflict resolution, and CSV and amount/date parsing. GitHub Actions runs them on every push, and the site deploys only if they pass.

## Deploy (GitHub Pages)

Pushing to `main` runs `.github/workflows/pages.yml`: tests first, then deploy. One-time setup: **Settings → Pages → Source: GitHub Actions**. When you change files, bump `VERSION` in `sw.js` so installed copies update.

## Architecture

| Layer | Choice |
| --- | --- |
| UI | Vanilla JavaScript ES modules, no build step (`src/app.js`) |
| Business rules | Pure, unit-tested functions (`src/calc.js`, `src/csv.js`) |
| Storage | IndexedDB (`src/store.js`); localStorage fallback |
| Offline | Service worker + web app manifest |
| Encryption | Web Crypto API: PBKDF2 → AES-256-GCM (`src/crypto.js`) |
| Sync | Supabase Auth + Postgres via REST, no SDK (`src/sync.js`, `supabase/schema.sql`) |
| Export | CSV and a dependency-free .xlsx writer (`src/xlsx.js`) |
| Hosting | GitHub Pages |

| File | Purpose |
| --- | --- |
| `index.html`, `styles.css` | App shell, add sheet, lock screen, styles |
| `src/app.js` | State, views, events, sync engine |
| `src/calc.js` | All financial calculations |
| `src/csv.js`, `src/xlsx.js` | Import/export |
| `src/crypto.js`, `src/sync.js`, `src/store.js` | Encryption, cloud sync, local database |
| `supabase/schema.sql` | Sync table, security policies, conflict trigger |
| `tools/mock-supabase.mjs` | Local sync server for testing |
| `tests/` | Unit tests |
