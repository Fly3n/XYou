# XYou — Reply Rank for X

<p align="center">
  <a href="README.md">简体中文</a> · <strong>English</strong> · <a href="https://chromewebstore.google.com/detail/xyou/gkkigajbfmojjahbldfjihhikdcockba">Chrome Web Store</a>
</p>

An open-source, local-first Chrome extension (Manifest V3, vanilla JS, zero build step, zero runtime dependencies) with **100% zero active network requests**. XYou helps you see who replies to your X (Twitter) posts most often, renders inline rank and relationship badges right beside usernames, and includes one-click "Copy Original Text" plus an optional posting schedule helper.

> **Privacy & Safety Promise**: All data stays strictly in your local browser (`IndexedDB` / `chrome.storage.local`). **Zero active requests to X APIs, zero server uploads, zero telemetry, zero ads, and never performs write actions (likes, follows, posts, or schedule confirmations) on your behalf.** See [PRIVACY.md](PRIVACY.md).

---

## Screenshots

| Bidirectional Leaderboard & Period Search | Inline Badges (Pill · Mutual/Fan · M) |
| :---: | :---: |
| ![Leaderboard](docs/assets/01-leaderboard.png) | ![Inline Badges](docs/assets/02-inline-badges.png) |
| **100% Passive Observation & Granular Toggles** | **Configurable Posting Schedule Helper** |
| ![Settings](docs/assets/03-settings-privacy.png) | ![Schedule Helper](docs/assets/04-schedule.png) |

---

## Core Features

### 1. Bidirectional Reply Leaderboard (Symmetric & Exact)
- **Inbound replies (determines rank)**: Direct level-1 replies to your root posts only.
- **Outbound replies (displayed as "You replied N")**: Your direct level-1 replies to others' root posts.
- **Flexible windows**: Switch between **7 / 15 / 30 / 60 / 90 days** locally with zero network calls; data rolls over after 90 days with an 80-day backup reminder.
- **Period-wide search & status filters**: Default view shows ranked users meeting your threshold & Top N, with combinable filters for **Blue Verified**, **Mutual**, and **Follower (follows you, not followed back)** (Mutual + Follower union to show everyone following you, intersected with Blue Verified); typing a query searches **everyone who interacted with you in the selected period** (unranked users are clearly marked and still support clicking to view up to 50 recent two-way replies).
- **JSON Backup & Restore**: One-click export of all records, settings, and a self-describing `_readme` schema (ready for cross-device migration or AI analysis). Restore merges safely by post ID without overwriting existing known fields.

### 2. 100% Zero Active Requests (Pure Passive Tap)
```text
Zero Active Fetch:
  X's own page responses ─▶ tap.js (MAIN) ─private random channel─▶ rel.js ─▶ content.js ─▶ Service Worker ─▶ IndexedDB
```
- Never calls `fetch` or `XMLHttpRequest` on its own, never touches `x-csrf-token` or Bearer tokens, and runs **zero `setInterval` polling loops** across `src/`.
- Passively records replies as you naturally browse your X **Notifications / Mentions** page, post replies (both standard `CreateTweet` and long `CreateNoteTweet`), or scroll your own **Replies** tab; when Schedule Helper is enabled, also calibrates your latest main post time from `UserTweets` on your own profile.

### 3. Inline Badges & Lightweight Helpers (Zero Extra Requests)
- **Rank Pill (`Rank · Inbound · Outbound`)**: Count-based color tiers (up to 4 threshold tiers + base color, chosen from an 8-color palette) adapting to X's light / dim / dark themes.
- **Relationship Chips**: Mutual follow (`互`) and follower (`粉`) indicators from in-page memory.
- **`M` Context Badge**: Marks notifications belonging to threads under your own posts (all nesting levels).
- **Share Menu "Copy Original Text"**: Inserted at the top of the share menu; copies full post text (including collapsed long `note_tweet` posts), expands `t.co` links, and attaches direct image / highest-bitrate mp4 URLs.
- **Manual AI Account Tagging** (off by default): Tag accounts locally by numeric `userId` via post `···` menus or popup member details, render a `🤖` indicator on timelines, replies, notifications, and profile headers, optionally CSS-hide tagged accounts on the Home feed, Notifications, and/or post replies without breaking React virtual scrolling, exclude them from the leaderboard by default (still searchable in period-wide search), manage the list in Settings, and persist across JSON backups and 90-day pruning.
- **Post View Count** (off by default): Passively reuses `views.count` to restore X's native bottom action-bar view counter beside Like (supports Chinese `1.7万` and English `17.4K` formats; skips automatically when native analytics is already shown), with zero extra requests.
- **Post Velocity Badge** (off by default): Passively reuses already-loaded `views.count` and timestamps to show hourly view velocity right beside top-right post actions on non-reply main posts within a 72-hour active window (≥ 100 views, 15-minute smoothing, green → soft-red → solid-red heat tiers adapting to X light/dark themes); disconnects its observer immediately when toggled off.
- **Optional Schedule Helper** (off by default for new accounts): Adds quick time slots and an always-visible previous/next timeline inside X's native schedule modal (showing gaps relative to "Now" before a slot is picked, then switching to the picked slot), with configurable daily windows (including overnight windows like `17:00–next day 12:00`), custom slot intervals (`15–240` min, default `30` min), configurable **priority windows** (also supporting overnight ranges) highlighted in amber inside the picker, grace-window catch-up for the current slot (`HH:MM+`), self-exclusion when rescheduling drafts, automatic collision avoidance, and never clicks Confirm for you.

### 4. Strict Multi-Account Isolation
- Isolated by numeric X `userId` (`uid-<userId>`), so changing `@handle` never loses history. Accounts where XYou is not enabled have zero observation and zero DOM injection.

---

## Installation

### Option 1: Chrome Web Store (Recommended)
Install directly from **[Chrome Web Store — XYou](https://chromewebstore.google.com/detail/xyou/gkkigajbfmojjahbldfjihhikdcockba)** for automatic updates.

### Option 2: Manual Install from GitHub Releases
1. Download the latest `XYou-vX.Y.Z.zip` from [GitHub Releases](https://github.com/Fly3n/XYou/releases) and extract it to a **fixed folder**.
2. Open `chrome://extensions` and enable **Developer mode**.
3. Click **Load unpacked** and select the extracted folder.

### Option 3: Build & Verify from Source
```bash
npm install
npm run check          # Static contract checks (incl. zero-active-fetch guard) + unit tests
npm run release:check  # Pre-release permission & cleanliness verification
npm run pack           # Build clean zip into dist/
npm run popup:preview  # Local mock preview at 127.0.0.1:17322
```

---

## Minimal Permissions
- `storage`: Local reply records, preferences, and optional 72-hour local debug logs (off by default, zero writes unless enabled in Settings).
- `alarms`: Single 12-hour local maintenance alarm (prunes records older than 90 days and refreshes local snapshots; zero network requests).
- `https://x.com/*`, `https://twitter.com/*`: Renders inline badges/helpers and passively observes responses already loaded by X.

Does **not** request `cookies`, `tabs`, `scripting`, `history`, or localhost permissions.

## Acknowledgements

- The top-right inline placement, minimalist icons, and green → soft-red → solid-red heat tiers of XYou's **Post Velocity Badge** directly draw from the design and open-source implementation of [FeedSieve](https://github.com/realchendahuang/feedsieve) (MIT License).
- The share-menu **"Copy Original Text"** entry was inspired by FeedSieve's share-menu enhancements (such as "Copy as Markdown") and implemented independently around XYou's passive in-page text/link/media extraction.
- The **Posting Schedule Helper** was likewise inspired by FeedSieve's scheduling workflow and built independently around XYou's 100% passive, zero-active-request architecture. Thanks to the FeedSieve author and community.

## License

[MIT](LICENSE)
