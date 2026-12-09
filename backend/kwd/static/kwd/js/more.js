/* Phones and tablets have no sidebar, and the bottom bar fits only a few tabs. Managers' shells show the first few tabs
   plus "More", which opens a menu with every page in the sidebar's groups (and Switch module). */
import { html, when } from './core.js'
import { Icon } from './ui.js'

// the bottom bar: the first `keep` tabs, then More (with the badge counts of the pages it holds)
export function barTabs(tabs, active, counts = {}, { keep = 4, open = false } = {}) {
  const shown = tabs.slice(0, keep)
  const hidden = tabs.slice(keep)
  const moreCount = hidden.reduce((n, t) => n + ((t.countKey && counts[t.countKey]) || 0), 0)
  return {
    tabs: [...shown, { id: '__more', label: 'More', icon: 'list', countKey: '__more' }],
    active: !open && shown.some((t) => t.id === active) ? active : '__more',
    counts: { ...counts, __more: moreCount },
  }
}

export function MoreMenu({ open, groups, active, counts = {}, onSwitch }) {
  if (!open) return ''
  return html`<div class="sheet-bg" data-more-close data-bg>
    <div class="sheet more-menu" role="dialog" aria-modal="true" aria-label="All pages">
      <div class="row"><h2 class="grow" style="margin:0">All pages</h2><button class="icon-btn" data-more-close aria-label="Close">✕</button></div>
      ${groups.map((g) => html`<div class="nav-label">${g.label}</div>
        <div class="more-grid">${g.items.map((t) => html`<button class="more-item${active === t.id ? ' active' : ''}" data-go="${t.id}">
          ${Icon(t.icon, 20)}<span>${t.label}</span>${when(t.countKey && counts[t.countKey] > 0, html`<span class="count">${counts[t.countKey]}</span>`)}</button>`)}</div>`)}
      ${onSwitch ? html`<button class="btn block" style="margin-top:16px" data-nav="switch">${Icon('swap', 18)} Switch module</button>` : ''}
    </div></div>`
}

// a click on More, on the dimmed background or on ✕: returns the new open state, or null when the click is not ours
export function moreClick(e, open) {
  const g = e.target.closest('[data-go]')
  if (g && g.dataset.go === '__more') return !open
  const c = e.target.closest('[data-more-close]')
  if (c && (!e.target.closest('.sheet') || e.target.closest('.icon-btn'))) return false
  return null
}
