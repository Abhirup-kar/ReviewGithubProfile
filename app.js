'use strict';

/* =============================================
   Constants & State
   ============================================= */
const GITHUB_API = 'https://api.github.com';
const STORAGE_KEYS = {
    token:       'gh_review_oauth_token',
    leaderboard: 'gh_review_leaderboard',
    history:     'gh_review_history',
    theme:       'gh_review_theme',
    searches:    'gh_review_recent_searches',
};
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 min

const apiCache = new Map();       // endpoint → { data, ts }
let authToken         = '';
let lastLoadedUsername = '';
let lastBattleData    = null;

const battleProfiles = { player1: null, player2: null };

// Chart instances
let chartInstances = {};

/* =============================================
   Toast Notifications  (replaces all alert())
   ============================================= */
function showToast(message, type = 'info', duration = 4000) {
    const container = document.getElementById('toastContainer');
    const iconMap = { success: '✅', error: '❌', info: 'ℹ️', warning: '⚠️' };

    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    toast.innerHTML = `
        <span class="toast-icon">${iconMap[type] || 'ℹ️'}</span>
        <span class="toast-msg">${message}</span>
        <span class="toast-close" onclick="dismissToast(this.parentElement)">✕</span>
    `;
    container.appendChild(toast);

    const timer = setTimeout(() => dismissToast(toast), duration);
    toast._timer = timer;
}

function dismissToast(toast) {
    if (!toast || !toast.parentElement) return;
    clearTimeout(toast._timer);
    toast.classList.add('hiding');
    setTimeout(() => toast.remove(), 260);
}

/* =============================================
   Dark Mode
   ============================================= */
function initTheme() {
    const saved = localStorage.getItem(STORAGE_KEYS.theme) || 'light';
    applyTheme(saved);
}

function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    document.getElementById('themeToggle').querySelector('.theme-icon').textContent =
        theme === 'dark' ? '☀️' : '🌙';
    localStorage.setItem(STORAGE_KEYS.theme, theme);
}

function toggleTheme() {
    const current = document.documentElement.getAttribute('data-theme') || 'light';
    applyTheme(current === 'dark' ? 'light' : 'dark');
    // Rebuild charts after theme switch so colors update
    if (lastLoadedUsername) {
        Object.values(chartInstances).forEach(c => c && c.destroy());
        chartInstances = {};
    }
}

document.getElementById('themeToggle').addEventListener('click', toggleTheme);

/* =============================================
   Loading Spinner
   ============================================= */
function showLoading(text = 'Fetching data…') {
    const el = document.getElementById('loadingSpinner');
    const txt = document.getElementById('loadingText');
    if (txt) txt.textContent = text;
    el.classList.remove('hidden');
}

function hideLoading() {
    document.getElementById('loadingSpinner').classList.add('hidden');
}

/* =============================================
   API — with caching
   ============================================= */
function getAuthHeaders() {
    const h = { Accept: 'application/vnd.github+json' };
    if (authToken) h.Authorization = `Bearer ${authToken}`;
    return h;
}

async function apiFetch(endpoint, bypassCache = false) {
    const cacheKey = endpoint + (authToken ? '|auth' : '');

    if (!bypassCache && apiCache.has(cacheKey)) {
        const { data, ts } = apiCache.get(cacheKey);
        if (Date.now() - ts < CACHE_TTL_MS) return data;
    }

    const response = await fetch(`${GITHUB_API}${endpoint}`, { headers: getAuthHeaders() });
    updateRateLimitStatus(response.headers);

    if (!response.ok) {
        if (response.status === 404) throw new Error('User not found — check the username.');
        if (response.status === 403) throw new Error('Rate limit exceeded. Add a GitHub token to get 5,000 req/hr.');
        const body = await response.json().catch(() => ({}));
        throw new Error(body.message || `GitHub API error ${response.status}`);
    }

    const data = await response.json();
    apiCache.set(cacheKey, { data, ts: Date.now() });
    return data;
}

function clearCache() { apiCache.clear(); }

/* =============================================
   Rate-limit status
   ============================================= */
function updateRateLimitStatus(headers) {
    const el = document.getElementById('rateLimitStatus');
    if (!el) return;
    const limit     = headers.get('x-ratelimit-limit');
    const remaining = headers.get('x-ratelimit-remaining');
    const reset     = headers.get('x-ratelimit-reset');
    if (!limit) { el.textContent = 'Rate limit: unknown'; return; }
    const resetTime = new Date(Number(reset) * 1000).toLocaleTimeString();
    el.textContent = `${remaining}/${limit} remaining · resets ${resetTime}`;
}

/* =============================================
   Auth
   ============================================= */
function saveToken() {
    const input = document.getElementById('githubToken');
    const value = input.value.trim();
    if (!value) { showToast('Please paste a GitHub token first.', 'warning'); return; }
    authToken = value;
    localStorage.setItem(STORAGE_KEYS.token, value);
    input.value = '';
    clearCache();
    updateAuthStatus();
    showToast('Token saved! Rate limit raised to 5,000 req/hr.', 'success');
}

function clearToken() {
    authToken = '';
    localStorage.removeItem(STORAGE_KEYS.token);
    const input = document.getElementById('githubToken');
    if (input) input.value = '';
    clearCache();
    updateAuthStatus();
    showToast('Token cleared.', 'info');
}

function updateAuthStatus() {
    const status = document.getElementById('authStatus');
    const badge  = document.getElementById('authBadge');
    if (status) status.textContent = authToken ? 'Authenticated with token' : 'Not authenticated';
    if (badge)  {
        badge.textContent = authToken ? 'Authenticated ✓' : 'Unauthenticated';
        badge.classList.toggle('authenticated', !!authToken);
    }
}

function initializeAuth() {
    authToken = localStorage.getItem(STORAGE_KEYS.token) || '';
    updateAuthStatus();
}

/* =============================================
   Recent Searches
   ============================================= */
function getRecentSearches() {
    return JSON.parse(localStorage.getItem(STORAGE_KEYS.searches) || '[]');
}

function addRecentSearch(username) {
    let searches = getRecentSearches().filter(s => s.toLowerCase() !== username.toLowerCase());
    searches.unshift(username);
    localStorage.setItem(STORAGE_KEYS.searches, JSON.stringify(searches.slice(0, 8)));
}

function clearRecentSearches() {
    localStorage.removeItem(STORAGE_KEYS.searches);
    document.getElementById('recentSearchesDropdown').classList.add('hidden');
}

function renderRecentDropdown(filter = '') {
    const dropdown = document.getElementById('recentSearchesDropdown');
    const searches = getRecentSearches().filter(s =>
        !filter || s.toLowerCase().startsWith(filter.toLowerCase())
    );
    if (!searches.length) { dropdown.classList.add('hidden'); return; }

    const frag = document.createDocumentFragment();
    searches.forEach(s => {
        const item = document.createElement('div');
        item.className = 'recent-dropdown-item';
        item.innerHTML = `<span class="recent-icon">🕒</span><span>${s}</span>`;
        item.addEventListener('mousedown', (e) => {
            e.preventDefault();
            document.getElementById('username').value = s;
            dropdown.classList.add('hidden');
            loadProfile();
        });
        frag.appendChild(item);
    });

    const clearRow = document.createElement('div');
    clearRow.className = 'recent-clear-btn';
    clearRow.textContent = 'Clear recent searches';
    clearRow.addEventListener('mousedown', (e) => { e.preventDefault(); clearRecentSearches(); });
    frag.appendChild(clearRow);

    dropdown.innerHTML = '';
    dropdown.appendChild(frag);
    dropdown.classList.remove('hidden');
}

/* =============================================
   Profile Tier / Badge
   ============================================= */
const TIERS = [
    { name: 'Legend',   min: 50000, cls: 'legend',   emoji: '🌟' },
    { name: 'Diamond',  min: 20000, cls: 'diamond',  emoji: '💎' },
    { name: 'Platinum', min: 8000,  cls: 'platinum', emoji: '🔷' },
    { name: 'Gold',     min: 3000,  cls: 'gold',     emoji: '🥇' },
    { name: 'Silver',   min: 1000,  cls: 'silver',   emoji: '🥈' },
    { name: 'Bronze',   min: 0,     cls: 'bronze',   emoji: '🥉' },
];

function getTier(score) {
    return TIERS.find(t => score >= t.min) || TIERS[TIERS.length - 1];
}

function applyTierBadge(elId, score) {
    const el = document.getElementById(elId);
    if (!el) return;
    const tier = getTier(score);
    el.textContent = `${tier.emoji} ${tier.name}`;
    el.className = `tier-badge ${tier.cls}`;
}

/* =============================================
   Profile Completion
   ============================================= */
function calcProfileCompletion(user) {
    const checks = [
        user.name, user.bio, user.location, user.company,
        user.blog, user.twitter_username, user.avatar_url,
        user.public_repos > 0,
        user.followers > 0,
    ];
    const done = checks.filter(Boolean).length;
    return Math.round((done / checks.length) * 100);
}

/* =============================================
   Data Calculations
   ============================================= */
function calculateLanguageStats(repos) {
    const langs = {};
    repos.forEach(r => { if (r.language) langs[r.language] = (langs[r.language] || 0) + 1; });
    return langs;
}

function calculateLanguageInsights(repos) {
    const ins = {};
    repos.forEach(r => {
        if (!r.language) return;
        if (!ins[r.language]) ins[r.language] = { repos: 0, stars: 0, forks: 0, size: 0 };
        ins[r.language].repos++;
        ins[r.language].stars += r.stargazers_count || 0;
        ins[r.language].forks += r.forks_count || 0;
        ins[r.language].size  += r.size || 0;
    });
    return Object.entries(ins)
        .map(([language, s]) => ({
            language, repos: s.repos, stars: s.stars, forks: s.forks,
            avgSize: Math.round(s.size / Math.max(s.repos, 1))
        }))
        .sort((a, b) => b.stars - a.stars)
        .slice(0, 10);
}

function calculateRepoStats(repos) {
    const stats = { totalStars: 0, totalForks: 0, totalSize: 0, openIssues: 0, forkedRepos: 0, originalRepos: 0 };
    repos.forEach(r => {
        stats.totalStars  += r.stargazers_count || 0;
        stats.totalForks  += r.forks_count || 0;
        stats.totalSize   += r.size || 0;
        stats.openIssues  += r.open_issues_count || 0;
        if (r.fork) stats.forkedRepos++; else stats.originalRepos++;
    });
    return stats;
}

function getTopRepos(repos, limit = 5) {
    return repos.filter(r => !r.fork).sort((a, b) => b.stargazers_count - a.stargazers_count).slice(0, limit);
}

function calculateBattleScore(user, repos, stats) {
    return (
        user.followers        * 2  +
        user.public_repos     * 5  +
        stats.totalStars      * 10 +
        stats.totalForks      * 5  +
        stats.originalRepos   * 8  +
        repos.length
    );
}

/* =============================================
   Heatmap & Timeline
   ============================================= */
function buildContributionHeatmapData(events) {
    const today = new Date();
    const byDate = {};
    for (let i = 0; i < 365; i++) {
        const d = new Date(today);
        d.setDate(today.getDate() - i);
        byDate[d.toISOString().slice(0, 10)] = 0;
    }
    events.forEach(ev => {
        const key = new Date(ev.created_at).toISOString().slice(0, 10);
        if (key in byDate) byDate[key]++;
    });
    return byDate;
}

function buildCommitTimeline(events) {
    const now = new Date();
    const months = [];
    const counts = [];
    for (let i = 11; i >= 0; i--) {
        const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
        months.push(`${d.toLocaleString('default', { month: 'short' })} ${d.getFullYear()}`);
        counts.push(0);
    }
    events.forEach(ev => {
        const evDate = new Date(ev.created_at);
        const idx = months.findIndex((_, i) => {
            const d = new Date(now.getFullYear(), now.getMonth() - (11 - i), 1);
            return evDate.getFullYear() === d.getFullYear() && evDate.getMonth() === d.getMonth();
        });
        if (idx >= 0) counts[idx] += ev.type === 'PushEvent' ? 2 : 1;
    });
    return { months, counts };
}

function getMostActiveMonth(timeline) {
    const max = Math.max(...timeline.counts);
    if (!max) return null;
    const idx = timeline.counts.indexOf(max);
    return { month: timeline.months[idx], count: max };
}

/* =============================================
   Highlight Bar
   ============================================= */
function renderHighlightsBar(user, repos, stats, timeline) {
    const container = document.getElementById('highlightsBar');
    if (!container) return;

    const chips = [];
    const mostActive = getMostActiveMonth(timeline);
    if (mostActive) chips.push(`📅 Most active: ${mostActive.month} (${mostActive.count} events)`);

    const topLang = Object.entries(calculateLanguageStats(repos)).sort((a,b) => b[1]-a[1])[0];
    if (topLang) chips.push(`💻 Top language: ${topLang[0]}`);

    const topRepo = getTopRepos(repos, 1)[0];
    if (topRepo) chips.push(`⭐ Best repo: ${topRepo.name} (${topRepo.stargazers_count} stars)`);

    const ratio = user.following > 0 ? (user.followers / user.following).toFixed(2) : '∞';
    chips.push(`👥 Follower ratio: ${ratio}x`);

    const joined = new Date(user.created_at);
    const years  = ((Date.now() - joined) / (1000 * 60 * 60 * 24 * 365.25)).toFixed(1);
    chips.push(`🗓️ Member for ${years} years`);

    container.innerHTML = chips.map(c => `<div class="highlight-chip">${c}</div>`).join('');
}

/* =============================================
   Chart Helpers
   ============================================= */
const CHART_COLORS = ['#238636','#f78166','#58a6ff','#d2a8ff','#ffa657','#79c0ff','#ff7b72','#3fb950'];

function isDark() {
    return document.documentElement.getAttribute('data-theme') === 'dark';
}

function chartTextColor()  { return isDark() ? '#8b949e' : '#5a6472'; }
function chartGridColor()  { return isDark() ? '#30363d' : '#e2e6ea'; }

function destroyChart(key) {
    if (chartInstances[key]) { chartInstances[key].destroy(); delete chartInstances[key]; }
}

/* =============================================
   Render Charts
   ============================================= */
function renderLanguageChart(languages) {
    const canvas = document.getElementById('languageChart');
    if (!canvas) return;
    destroyChart('language');

    const sorted = Object.entries(languages).sort((a, b) => b[1] - a[1]).slice(0, 8);
    chartInstances.language = new Chart(canvas.getContext('2d'), {
        type: 'doughnut',
        data: {
            labels: sorted.map(([l]) => l),
            datasets: [{ data: sorted.map(([,c]) => c), backgroundColor: CHART_COLORS, borderWidth: 2, borderColor: isDark() ? '#161b22' : '#fff' }]
        },
        options: {
            responsive: true,
            plugins: {
                legend: { position: 'right', labels: { color: chartTextColor(), font: { family: 'Outfit' }, padding: 14 } }
            }
        }
    });
}

function renderRepoStatsChart(stats) {
    const canvas = document.getElementById('repoStatsChart');
    if (!canvas) return;
    destroyChart('repoStats');

    chartInstances.repoStats = new Chart(canvas.getContext('2d'), {
        type: 'bar',
        data: {
            labels: ['Original', 'Forked', 'Open Issues'],
            datasets: [{
                label: 'Count',
                data: [stats.originalRepos, stats.forkedRepos, stats.openIssues],
                backgroundColor: ['#238636','#f78166','#58a6ff'],
                borderRadius: 6, borderWidth: 0
            }]
        },
        options: {
            responsive: true,
            scales: {
                y: { beginAtZero: true, ticks: { stepSize: 1, color: chartTextColor() }, grid: { color: chartGridColor() } },
                x: { ticks: { color: chartTextColor() }, grid: { display: false } }
            },
            plugins: { legend: { display: false } }
        }
    });
}

function renderCommitTimelineChart(timeline) {
    const canvas = document.getElementById('commitTimelineChart');
    if (!canvas) return;
    destroyChart('timeline');

    chartInstances.timeline = new Chart(canvas.getContext('2d'), {
        type: 'line',
        data: {
            labels: timeline.months,
            datasets: [{
                label: 'Activity Score',
                data: timeline.counts,
                borderColor: '#238636',
                backgroundColor: 'rgba(35,134,54,.15)',
                fill: true, tension: 0.4, pointRadius: 4,
                pointBackgroundColor: '#238636'
            }]
        },
        options: {
            responsive: true,
            scales: {
                y: { beginAtZero: true, ticks: { color: chartTextColor() }, grid: { color: chartGridColor() } },
                x: { ticks: { color: chartTextColor(), maxRotation: 45 }, grid: { display: false } }
            },
            plugins: { legend: { display: false } }
        }
    });
}

function renderHistoryChart(username) {
    const canvas = document.getElementById('historyChart');
    if (!canvas) return;
    destroyChart('history');

    const records = getHistory().filter(e => e.username.toLowerCase() === username.toLowerCase());
    chartInstances.history = new Chart(canvas.getContext('2d'), {
        type: 'line',
        data: {
            labels: records.map(e => new Date(e.timestamp).toLocaleDateString()),
            datasets: [{
                label: 'Battle Score',
                data: records.map(e => e.score),
                borderColor: '#f78166',
                backgroundColor: 'rgba(247,129,102,.14)',
                fill: true, tension: 0.3, pointRadius: 4,
                pointBackgroundColor: '#f78166'
            }]
        },
        options: {
            responsive: true,
            scales: {
                y: { beginAtZero: true, ticks: { color: chartTextColor() }, grid: { color: chartGridColor() } },
                x: { ticks: { color: chartTextColor() }, grid: { display: false } }
            },
            plugins: { legend: { display: false } }
        }
    });
}

function renderBattleChart(p1, p2) {
    const canvas = document.getElementById('battleChart');
    if (!canvas) return;
    destroyChart('battle');

    // Normalize so radar is readable even with wildly different values
    const raw = [
        [p1.user.followers, p2.user.followers],
        [p1.user.public_repos, p2.user.public_repos],
        [p1.stats.totalStars, p2.stats.totalStars],
        [p1.stats.totalForks, p2.stats.totalForks],
        [p1.stats.originalRepos, p2.stats.originalRepos],
    ];
    const normalize = arr => {
        const maxVal = Math.max(...arr, 1);
        return arr.map(v => Math.round((v / maxVal) * 100));
    };
    const p1data = raw.map(pair => normalize(pair)[0]);
    const p2data = raw.map(pair => normalize(pair)[1]);

    chartInstances.battle = new Chart(canvas.getContext('2d'), {
        type: 'radar',
        data: {
            labels: ['Followers', 'Repos', 'Stars', 'Forks', 'Original Repos'],
            datasets: [
                {
                    label: p1.user.login,
                    data: p1data,
                    backgroundColor: 'rgba(35,134,54,.2)',
                    borderColor: '#238636', borderWidth: 2, pointBackgroundColor: '#238636'
                },
                {
                    label: p2.user.login,
                    data: p2data,
                    backgroundColor: 'rgba(247,129,102,.2)',
                    borderColor: '#f78166', borderWidth: 2, pointBackgroundColor: '#f78166'
                }
            ]
        },
        options: {
            responsive: true,
            scales: {
                r: {
                    beginAtZero: true, max: 100,
                    ticks: { display: false },
                    grid: { color: chartGridColor() },
                    pointLabels: { color: chartTextColor(), font: { family: 'Outfit', size: 12 } }
                }
            },
            plugins: { legend: { labels: { color: chartTextColor(), font: { family: 'Outfit' } } } }
        }
    });
}

/* =============================================
   Render DOM Sections
   ============================================= */
function renderLanguageInsights(insights) {
    const el = document.getElementById('languageInsights');
    if (!el) return;
    if (!insights.length) { el.innerHTML = '<p class="muted-text">No language data found.</p>'; return; }

    const frag = document.createDocumentFragment();
    insights.forEach(item => {
        const card = document.createElement('div');
        card.className = 'insight-card';
        card.innerHTML = `
            <h4>${item.language}</h4>
            <p>Repos: <strong>${item.repos}</strong></p>
            <p>Stars: <strong>${item.stars}</strong></p>
            <p>Forks: <strong>${item.forks}</strong></p>
            <p>Avg size: <strong>${item.avgSize} KB</strong></p>
        `;
        frag.appendChild(card);
    });
    el.innerHTML = '';
    el.appendChild(frag);
}

function renderContributionHeatmap(dataByDate) {
    const el = document.getElementById('contributionHeatmap');
    if (!el) return;

    const dates  = Object.keys(dataByDate).sort();
    const values = Object.values(dataByDate);
    const max    = Math.max(1, ...values);

    const getHeatLevel = (count) => {
        if (count === 0) return 'var(--heat-0)';
        const pct = count / max;
        if (pct < 0.25) return 'var(--heat-1)';
        if (pct < 0.50) return 'var(--heat-2)';
        if (pct < 0.75) return 'var(--heat-3)';
        return 'var(--heat-4)';
    };

    const frag = document.createDocumentFragment();
    dates.forEach(date => {
        const count = dataByDate[date];
        const cell  = document.createElement('div');
        cell.className = 'heat-cell';
        cell.style.background = getHeatLevel(count);
        cell.title = `${date}: ${count} event${count !== 1 ? 's' : ''}`;
        frag.appendChild(cell);
    });
    el.innerHTML = '';
    el.appendChild(frag);
}

function renderOrganizationAnalysis(orgs) {
    const el = document.getElementById('organizationList');
    if (!el) return;
    if (!orgs.length) { el.innerHTML = '<p class="muted-text">No public organization memberships.</p>'; return; }

    const frag = document.createDocumentFragment();
    orgs.forEach(org => {
        const a = document.createElement('a');
        a.className = 'org-card';
        a.href = `https://github.com/${org.login}`;
        a.target = '_blank'; a.rel = 'noreferrer';
        a.innerHTML = `<img src="${org.avatar_url}" alt="${org.login}" loading="lazy"><span>${org.login}</span>`;
        frag.appendChild(a);
    });
    el.innerHTML = '';
    el.appendChild(frag);
}

function renderTopRepos(repos) {
    const el = document.getElementById('topReposList');
    if (!el) return;
    const frag = document.createDocumentFragment();
    repos.forEach(repo => {
        const card = document.createElement('div');
        card.className = 'repo-card';
        const topics = (repo.topics || []).slice(0, 5)
            .map(t => `<span class="topic-chip">${t}</span>`).join('');
        card.innerHTML = `
            <h4><a href="${repo.html_url}" target="_blank" rel="noreferrer">${repo.name}</a></h4>
            <p>${repo.description || 'No description available.'}</p>
            <div class="repo-stats">
                <span>⭐ ${repo.stargazers_count}</span>
                <span>🔱 ${repo.forks_count}</span>
                <span>👁️ ${repo.watchers_count}</span>
                <span>📝 ${repo.language || 'Unknown'}</span>
            </div>
            ${topics ? `<div class="repo-topics">${topics}</div>` : ''}
        `;
        frag.appendChild(card);
    });
    el.innerHTML = '';
    el.appendChild(frag);
}

function renderProfileMeta(user) {
    const el = document.getElementById('profileMeta');
    if (!el) return;
    const items = [];
    if (user.location)          items.push(`<span class="meta-item">📍 ${user.location}</span>`);
    if (user.company)           items.push(`<span class="meta-item">🏢 ${user.company.trim()}</span>`);
    if (user.blog)              items.push(`<span class="meta-item">🌐 <a href="${/^https?:\/\//.test(user.blog) ? user.blog : 'https://'+user.blog}" target="_blank" rel="noreferrer">${user.blog}</a></span>`);
    if (user.twitter_username)  items.push(`<span class="meta-item">🐦 <a href="https://x.com/${user.twitter_username}" target="_blank" rel="noreferrer">@${user.twitter_username}</a></span>`);
    el.innerHTML = items.join('');
}

/* =============================================
   Leaderboard
   ============================================= */
function getLeaderboard()         { return JSON.parse(localStorage.getItem(STORAGE_KEYS.leaderboard) || '[]'); }
function saveLeaderboard(entries)  { localStorage.setItem(STORAGE_KEYS.leaderboard, JSON.stringify(entries)); }

function clearLeaderboard() {
    localStorage.removeItem(STORAGE_KEYS.leaderboard);
    renderLeaderboard();
    showToast('Leaderboard cleared.', 'info');
}

function updateLeaderboard(username, score) {
    const entries  = getLeaderboard();
    const existing = entries.find(e => e.username.toLowerCase() === username.toLowerCase());
    if (existing) {
        existing.score     = Math.max(existing.score, score);
        existing.updatedAt = new Date().toISOString();
    } else {
        entries.push({ username, score, updatedAt: new Date().toISOString() });
    }
    entries.sort((a, b) => b.score - a.score);
    saveLeaderboard(entries.slice(0, 25));
    renderLeaderboard();
}

function renderLeaderboard() {
    const el = document.getElementById('leaderboardList');
    if (!el) return;
    const entries = getLeaderboard();
    if (!entries.length) {
        el.innerHTML = '<p class="muted-text">No data yet. Analyze a profile or run a battle.</p>';
        return;
    }

    const medals = ['🥇', '🥈', '🥉'];
    const rows = entries.map((e, i) => {
        const tier = getTier(e.score);
        return `<tr>
            <td class="rank-medal">${medals[i] || `#${i + 1}`}</td>
            <td><strong>${e.username}</strong> <span style="font-size:.75em;color:var(--text-muted)">${tier.emoji} ${tier.name}</span></td>
            <td style="font-family:'Space Mono',monospace;color:var(--score-color);font-weight:700">${e.score.toLocaleString()}</td>
            <td style="color:var(--text-muted);font-size:.82em">${new Date(e.updatedAt).toLocaleDateString()}</td>
        </tr>`;
    }).join('');

    el.innerHTML = `
        <table class="comparison-table">
            <thead><tr><th>Rank</th><th>Username</th><th>Best Score</th><th>Updated</th></tr></thead>
            <tbody>${rows}</tbody>
        </table>`;
}

/* =============================================
   History
   ============================================= */
function getHistory()        { return JSON.parse(localStorage.getItem(STORAGE_KEYS.history) || '[]'); }
function saveHistory(entries) { localStorage.setItem(STORAGE_KEYS.history, JSON.stringify(entries)); }

function addHistorySnapshot(username, score, stats) {
    const entries = getHistory();
    entries.push({ username, score, totalStars: stats.totalStars, totalForks: stats.totalForks, repos: stats.originalRepos + stats.forkedRepos, timestamp: new Date().toISOString() });
    saveHistory(entries.slice(-300));
}

function renderHistoryList(username) {
    const el = document.getElementById('historyList');
    if (!el) return;
    const entries = getHistory().filter(e => e.username.toLowerCase() === username.toLowerCase()).slice(-10).reverse();
    if (!entries.length) { el.innerHTML = '<p class="muted-text">No snapshots yet for this user.</p>'; return; }

    const frag = document.createDocumentFragment();
    entries.forEach(e => {
        const card = document.createElement('div');
        card.className = 'repo-card';
        card.innerHTML = `
            <h4>${e.username} — Score <span style="color:var(--score-color)">${e.score.toLocaleString()}</span></h4>
            <p>${new Date(e.timestamp).toLocaleString()}</p>
            <div class="repo-stats">
                <span>⭐ ${e.totalStars}</span>
                <span>🔱 ${e.totalForks}</span>
                <span>📦 ${e.repos} repos</span>
            </div>`;
        frag.appendChild(card);
    });
    el.innerHTML = '';
    el.appendChild(frag);
}

/* =============================================
   Export Functions
   ============================================= */
async function exportProfileAsImage() {
    const profileResult = document.getElementById('profileResult');
    if (!profileResult || profileResult.classList.contains('hidden')) {
        showToast('Load a profile first.', 'warning'); return;
    }
    showLoading('Rendering image…');
    try {
        const canvas = await html2canvas(profileResult, { scale: 2, backgroundColor: isDark() ? '#161b22' : '#ffffff', useCORS: true });
        const link = document.createElement('a');
        link.download = `${lastLoadedUsername || 'github-profile'}-review.png`;
        link.href = canvas.toDataURL('image/png');
        link.click();
        showToast('Image exported!', 'success');
    } catch (err) {
        showToast(`Export failed: ${err.message}`, 'error');
    } finally { hideLoading(); }
}

async function exportProfileAsPdf() {
    const profileResult = document.getElementById('profileResult');
    if (!profileResult || profileResult.classList.contains('hidden')) {
        showToast('Load a profile first.', 'warning'); return;
    }
    showLoading('Generating PDF…');
    try {
        const canvas  = await html2canvas(profileResult, { scale: 2, backgroundColor: '#ffffff', useCORS: true });
        const imgData = canvas.toDataURL('image/png');
        const { jsPDF } = window.jspdf;
        const pdf = new jsPDF({ orientation: 'portrait', unit: 'px', format: 'a4' });
        const pageWidth  = pdf.internal.pageSize.getWidth();
        const pageHeight = (canvas.height * pageWidth) / canvas.width;
        pdf.addImage(imgData, 'PNG', 10, 10, pageWidth - 20, Math.min(pageHeight, 1100));
        pdf.save(`${lastLoadedUsername || 'github-profile'}-review.pdf`);
        showToast('PDF exported!', 'success');
    } catch (err) {
        showToast(`PDF export failed: ${err.message}`, 'error');
    } finally { hideLoading(); }
}

async function exportBattleAsImage() {
    const battleResult = document.getElementById('battleResult');
    if (!battleResult || battleResult.classList.contains('hidden')) {
        showToast('Run a battle first.', 'warning'); return;
    }
    showLoading('Rendering battle image…');
    try {
        const canvas = await html2canvas(battleResult, { scale: 2, backgroundColor: isDark() ? '#161b22' : '#ffffff', useCORS: true });
        const link = document.createElement('a');
        link.download = 'github-battle.png';
        link.href = canvas.toDataURL('image/png');
        link.click();
        showToast('Battle image exported!', 'success');
    } catch (err) {
        showToast(`Export failed: ${err.message}`, 'error');
    } finally { hideLoading(); }
}

function copyProfileLink() {
    if (!lastLoadedUsername) { showToast('Load a profile first.', 'warning'); return; }
    const url = `https://github.com/${lastLoadedUsername}`;
    navigator.clipboard.writeText(url).then(() => {
        showToast(`GitHub link copied: ${url}`, 'success');
    }).catch(() => {
        showToast('Copy failed — try manually.', 'error');
    });
}

function copyBattleResult() {
    if (!lastBattleData) { showToast('Run a battle first.', 'warning'); return; }
    const { p1, p2, winner } = lastBattleData;
    const text = [
        '⚔️ GitHub Battle Result',
        `${p1.user.login}: ${p1.score.toLocaleString()} pts`,
        `${p2.user.login}: ${p2.score.toLocaleString()} pts`,
        `🏆 Winner: ${winner}`,
        `Source: https://github.com/${p1.user.login} vs https://github.com/${p2.user.login}`,
    ].join('\n');
    navigator.clipboard.writeText(text).then(() => {
        showToast('Battle results copied to clipboard!', 'success');
    }).catch(() => {
        showToast('Copy failed — try manually.', 'error');
    });
}

/* =============================================
   Comparison Table
   ============================================= */
function renderComparisonTable(p1, p2) {
    document.getElementById('player1Header').textContent = p1.user.login;
    document.getElementById('player2Header').textContent = p2.user.login;

    const metrics = [
        { label: 'Followers',      p1: p1.user.followers,       p2: p2.user.followers },
        { label: 'Following',      p1: p1.user.following,       p2: p2.user.following },
        { label: 'Public Repos',   p1: p1.user.public_repos,    p2: p2.user.public_repos },
        { label: 'Total Stars',    p1: p1.stats.totalStars,     p2: p2.stats.totalStars },
        { label: 'Total Forks',    p1: p1.stats.totalForks,     p2: p2.stats.totalForks },
        { label: 'Original Repos', p1: p1.stats.originalRepos,  p2: p2.stats.originalRepos },
        { label: 'Forked Repos',   p1: p1.stats.forkedRepos,    p2: p2.stats.forkedRepos },
        { label: 'Open Issues',    p1: p1.stats.openIssues,     p2: p2.stats.openIssues },
        { label: '🏆 Battle Score', p1: p1.score,               p2: p2.score },
    ];

    const tbody = document.getElementById('comparisonTableBody');
    const frag  = document.createDocumentFragment();
    metrics.forEach(m => {
        const row = document.createElement('tr');
        const p1Wins = m.p1 > m.p2;
        const p2Wins = m.p2 > m.p1;
        row.innerHTML = `
            <td><strong>${m.label}</strong></td>
            <td class="${p1Wins ? 'winner-cell' : ''}">${m.p1.toLocaleString()}</td>
            <td class="${p2Wins ? 'winner-cell' : ''}">${m.p2.toLocaleString()}</td>`;
        frag.appendChild(row);
    });
    tbody.innerHTML = '';
    tbody.appendChild(frag);
}

/* =============================================
   Main: Load Profile
   ============================================= */
async function loadProfile() {
    const username = document.getElementById('username').value.trim();
    if (!username) { showToast('Please enter a GitHub username.', 'warning'); return; }

    document.getElementById('recentSearchesDropdown').classList.add('hidden');
    showLoading(`Loading ${username}…`);

    try {
        const [user, repos, events, orgs] = await Promise.all([
            apiFetch(`/users/${username}`),
            apiFetch(`/users/${username}/repos?per_page=100&sort=updated`),
            apiFetch(`/users/${username}/events/public?per_page=100`),
            apiFetch(`/users/${username}/orgs`),
        ]);

        lastLoadedUsername = user.login;
        addRecentSearch(user.login);

        // Profile header
        document.getElementById('profileAvatar').src  = user.avatar_url;
        document.getElementById('profileName').textContent  = user.name || user.login;
        document.getElementById('profileLogin').textContent = `@${user.login}`;
        document.getElementById('profileBio').textContent   = user.bio || 'No bio available.';
        document.getElementById('followers').textContent    = user.followers.toLocaleString();
        document.getElementById('following').textContent    = user.following.toLocaleString();
        document.getElementById('publicRepos').textContent  = user.public_repos.toLocaleString();

        // Account age
        const joined = new Date(user.created_at);
        const ageYrs = ((Date.now() - joined) / (1000 * 60 * 60 * 24 * 365.25)).toFixed(1);
        document.getElementById('accountAge').textContent = ageYrs;

        // Meta & completion
        renderProfileMeta(user);
        const pct = calcProfileCompletion(user);
        document.getElementById('completionFill').style.width = `${pct}%`;
        document.getElementById('completionPct').textContent  = `${pct}%`;

        // Computed stats
        const languages      = calculateLanguageStats(repos);
        const langInsights   = calculateLanguageInsights(repos);
        const stats          = calculateRepoStats(repos);
        const topRepos       = getTopRepos(repos);
        const heatmapData    = buildContributionHeatmapData(events);
        const timeline       = buildCommitTimeline(events);
        const score          = calculateBattleScore(user, repos, stats);

        // Stat cards
        document.getElementById('totalStars').textContent       = stats.totalStars.toLocaleString();
        document.getElementById('totalForks').textContent       = stats.totalForks.toLocaleString();
        document.getElementById('totalCommits').textContent     = events.length.toLocaleString();
        document.getElementById('avgRepoSize').textContent      = repos.length ? Math.round(stats.totalSize / repos.length).toLocaleString() : '0';
        document.getElementById('battleScoreDisplay').textContent = score.toLocaleString();
        const ratio = user.following > 0 ? (user.followers / user.following).toFixed(2) : '∞';
        document.getElementById('ffRatio').textContent = ratio;

        // Tier badge
        applyTierBadge('tierBadge', score);

        // Renders
        renderHighlightsBar(user, repos, stats, timeline);
        renderLanguageChart(languages);
        renderRepoStatsChart(stats);
        renderCommitTimelineChart(timeline);
        renderTopRepos(topRepos);
        renderLanguageInsights(langInsights);
        renderContributionHeatmap(heatmapData);
        renderOrganizationAnalysis(orgs);

        addHistorySnapshot(user.login, score, stats);
        updateLeaderboard(user.login, score);
        renderHistoryList(user.login);
        renderHistoryChart(user.login);

        document.getElementById('profileResult').classList.remove('hidden');
        document.getElementById('profileActions').style.display = 'flex';
        document.getElementById('profileResult').scrollIntoView({ behavior: 'smooth', block: 'start' });
        showToast(`Profile loaded for ${user.login} ${getTier(score).emoji}`, 'success');
    } catch (err) {
        showToast(`Error: ${err.message}`, 'error');
    } finally {
        hideLoading();
    }
}

/* =============================================
   Battle: Load Player
   ============================================= */
async function loadBattleProfile(playerNum) {
    const username = document.getElementById(`battleUser${playerNum}`).value.trim();
    if (!username) { showToast(`Please enter a username for Player ${playerNum}.`, 'warning'); return; }

    showLoading(`Loading Player ${playerNum}…`);
    try {
        const [user, repos] = await Promise.all([
            apiFetch(`/users/${username}`),
            apiFetch(`/users/${username}/repos?per_page=100&sort=updated`),
        ]);
        const stats = calculateRepoStats(repos);
        const score = calculateBattleScore(user, repos, stats);
        battleProfiles[`player${playerNum}`] = { user, repos, stats, score };
        updateLeaderboard(user.login, score);

        const indicator = document.getElementById(`p${playerNum}Indicator`);
        if (indicator) {
            const tier = getTier(score);
            indicator.textContent = `${user.login} loaded ${tier.emoji} (Score: ${score.toLocaleString()})`;
            indicator.classList.add('loaded');
        }
        showToast(`Player ${playerNum}: ${user.login} loaded!`, 'success');
    } catch (err) {
        showToast(`Error loading Player ${playerNum}: ${err.message}`, 'error');
    } finally { hideLoading(); }
}

/* =============================================
   Battle: Start
   ============================================= */
async function startBattle() {
    if (!battleProfiles.player1 || !battleProfiles.player2) {
        showToast('Please load both players before starting!', 'warning'); return;
    }
    showLoading('Calculating battle…');
    try {
        const p1 = battleProfiles.player1;
        const p2 = battleProfiles.player2;

        document.getElementById('battleAvatar1').src     = p1.user.avatar_url;
        document.getElementById('battleName1').textContent   = p1.user.login;
        document.getElementById('battleScore1').textContent  = `Score: ${p1.score.toLocaleString()}`;
        document.getElementById('battleTier1').textContent   = `${getTier(p1.score).emoji} ${getTier(p1.score).name}`;

        document.getElementById('battleAvatar2').src     = p2.user.avatar_url;
        document.getElementById('battleName2').textContent   = p2.user.login;
        document.getElementById('battleScore2').textContent  = `Score: ${p2.score.toLocaleString()}`;
        document.getElementById('battleTier2').textContent   = `${getTier(p2.score).emoji} ${getTier(p2.score).name}`;

        const winner = p1.score > p2.score ? p1.user.login
                     : p2.score > p1.score ? p2.user.login
                     : "It's a Tie!";
        document.getElementById('winnerText').textContent = winner;

        lastBattleData = { p1, p2, winner };

        renderBattleChart(p1, p2);
        renderComparisonTable(p1, p2);
        updateLeaderboard(p1.user.login, p1.score);
        updateLeaderboard(p2.user.login, p2.score);

        document.getElementById('battleResult').classList.remove('hidden');
        document.getElementById('battleResult').scrollIntoView({ behavior: 'smooth', block: 'start' });

        const msg = p1.score === p2.score
            ? "It's a tie! Perfectly matched. 🤝"
            : `${winner} wins with ${Math.abs(p1.score - p2.score).toLocaleString()} more points! 🎉`;
        showToast(msg, 'success', 6000);
    } catch (err) {
        showToast(`Error: ${err.message}`, 'error');
    } finally { hideLoading(); }
}

/* =============================================
   Keyboard & Event Listeners
   ============================================= */
const usernameInput = document.getElementById('username');

usernameInput?.addEventListener('keypress', e => { if (e.key === 'Enter') loadProfile(); });
usernameInput?.addEventListener('focus',    () => renderRecentDropdown(usernameInput.value));
usernameInput?.addEventListener('input',    () => renderRecentDropdown(usernameInput.value));
usernameInput?.addEventListener('blur',     () => setTimeout(() => {
    document.getElementById('recentSearchesDropdown').classList.add('hidden');
}, 200));

document.getElementById('battleUser1')?.addEventListener('keypress', e => { if (e.key === 'Enter') loadBattleProfile(1); });
document.getElementById('battleUser2')?.addEventListener('keypress', e => { if (e.key === 'Enter') loadBattleProfile(2); });

// Global keyboard shortcut: Ctrl+K / Cmd+K to focus search
document.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'k') {
        e.preventDefault();
        usernameInput?.focus();
        usernameInput?.select();
    }
});

/* =============================================
   Init
   ============================================= */
window.addEventListener('DOMContentLoaded', () => {
    initTheme();
    initializeAuth();
    renderLeaderboard();
});
