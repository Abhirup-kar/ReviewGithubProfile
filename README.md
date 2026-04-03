# GitHub Profile Review & Battle

A browser-based GitHub profile analytics app that reviews a user profile, compares two profiles head-to-head, and tracks leaderboard/history data locally in the browser.

## Features

- Review any GitHub profile by username
- Compare two profiles in a battle view
- Display profile stats, repositories, language usage, activity, and contribution heatmap
- Show a leaderboard based on battle scores
- Save recent searches in local storage
- Export profile results as image or PDF
- Toggle light and dark themes
- Optionally add a GitHub Personal Access Token to raise the API rate limit

## Tech Stack

- HTML
- CSS
- JavaScript
- Chart.js
- html2canvas
- jsPDF

## How to Run

1. Open `index.html` in a web browser.
2. If you want the app to use a GitHub token, paste it into the authentication field and save it.
3. Enter a GitHub username to analyze a profile, or use the battle section to compare two users.

## Notes

- The app stores token, recent searches, leaderboard data, history, and theme preference in `localStorage`.
- Without a token, GitHub API requests are subject to the unauthenticated rate limit.
- External libraries are loaded from CDNs, so an internet connection is required.

## Project Files

- `index.html` - Main UI and page structure
- `styles.css` - App styling and theme variables
- `app.js` - GitHub API logic, analytics, exports, and UI behavior
