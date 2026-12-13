import { html, raw, supabase, errText, toast } from './core.js'
import { fmtINR } from './lib.js'

function showQr(row) {
  const dialog = document.createElement('dialog')
  dialog.className = 'collection-qr-dialog'
  dialog.setAttribute('aria-label', 'UPI payment QR')
  dialog.innerHTML = html`<div><strong>Scan to pay ${fmtINR(row.amount / 100)}</strong>
    <form method="dialog"><button class="btn" autofocus>Close</button></form></div>
    <img src="${row.share_url}" alt="Scan to pay with UPI">`.toString()
  document.body.append(dialog)
  dialog.addEventListener('close', () => dialog.remove(), { once: true })
  dialog.showModal()
}

export function collectionPanel(sale, S) {
  if (!sale.invoice_no) return ''
  const rows = S.collectionRows || []
  const due = Number(sale.total) - Number(sale.amount_received)
  const open = rows.some(r => ['creating', 'pending', 'closing', 'needs_review'].includes(r.status))
  return html`<section class="card collection-panel"><div class="collection-heading"><h3>Razorpay collections</h3>
    <button class="btn" data-act="refreshCollections">Refresh payments</button></div>
    ${S.collectionError ? html`<p class="error">${S.collectionError}</p>` : ''}
    ${sale.status === 'active' && due > 0 && S.collectionRows && !open ? html`
      <div class="collection-form"><label>Amount to collect (₹)<input type="number" min="0.01" step="0.01" max="${due}" data-bind="collectionAmount" value="${S.collectionAmount}"></label>
      <div class="collection-buttons">${['link', 'qr'].map(channel => html`<button class="btn" data-act="issueCollection" data-channel="${channel}" ${S.collectBusy ? raw('disabled') : ''}>${channel === 'qr' ? 'Generate UPI QR' : 'Create payment link'}</button>`)}</div></div>` : ''}
    ${rows.map(r => html`<div><p>${fmtINR(r.amount / 100)} · ${r.channel === 'qr' ? 'UPI QR' : 'Payment link'} · ${r.status.replace('_',' ')}</p>
      ${r.share_url && r.channel === 'qr' ? html`<button class="btn" data-act="showCollectionQr" data-id="${r.id}">Show UPI QR</button>` : ''}
      ${r.share_url && r.channel === 'link' ? html`<div class="collection-buttons"><a class="btn" href="${r.share_url}" target="_blank" rel="noopener noreferrer">Open payment link</a>
        <button class="btn" data-act="copyCollection" data-url="${r.share_url}">Copy link</button></div>` : ''}</div>`)}
    </section>`
}

export function collectionActions(kind) {
  return {
    async select(el) {
      const sale = this.S.rows.find(row => row.id === el.dataset.id)
      this.set({ selected: sale.id, collectionRows: null, collectBusy: false, collectionError: '',
        collectionAmount: Math.max(0, Number(sale.total) - Number(sale.amount_received)).toFixed(2) })
      await this.actions.collectionHistory.call(this)
    },
    async collectionHistory() {
      const sale = this.S.selected
      const { data, error } = await supabase.rpc('razorpay_history', { kind, sale })
      if (sale === this.S.selected) this.set({ collectionRows: data, collectionError: error ? errText(error) : '' })
    },
    async refreshCollections() {
      await this.actions.load.call(this)
      await this.actions.collectionHistory.call(this)
    },
    async issueCollection(el) {
      if (this.S.collectBusy) return
      const sale = this.S.selected
      this.set({ collectBusy: true, collectionError: '' })
      const { data, error } = await supabase.rpc('razorpay_create', { kind, sale, amount: this.S.collectionAmount, channel: el.dataset.channel })
      if (sale !== this.S.selected) return
      this.set({ collectBusy: false })
      if (error) return this.set({ collectionError: errText(error) })
      await this.actions.collectionHistory.call(this)
      if (sale === this.S.selected && el.dataset.channel === 'qr') {
        const row = this.S.collectionRows?.find(row => row.id === data)
        if (row?.share_url) showQr(row)
      }
    },
    showCollectionQr(el) {
      const row = this.S.collectionRows?.find(row => row.id === el.dataset.id)
      if (row?.share_url) showQr(row)
    },
    async copyCollection(el) {
      try {
        await navigator.clipboard.writeText(el.dataset.url)
        toast('Payment link copied')
      }
      catch { this.set({ collectionError: 'Open the payment link and copy its address.' }) }
    },
  }
}
