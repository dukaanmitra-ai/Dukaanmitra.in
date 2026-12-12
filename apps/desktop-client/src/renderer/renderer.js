let eventSource = null;
let highlightedProposalId = null;

function getSession() {
  return {
    coreUrl: document.getElementById('coreUrlInput').value.trim().replace(/\/$/, ''),
    actorId: document.getElementById('actorIdInput').value.trim() || 'founder_super_admin',
    role: document.getElementById('actorRoleSelect').value || 'super_admin',
  };
}

function showToast(message) {
  const el = document.getElementById('toast');
  el.textContent = message;
  el.style.display = 'block';
  setTimeout(() => { el.style.display = 'none'; }, 3500);
}

function makeKey(prefix) {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

async function fetchApprovals() {
  const { coreUrl, actorId, role } = getSession();
  const listEl = document.getElementById('queueList');
  try {
    const resp = await fetch(`${coreUrl}/api/v1/approvals`, {
      headers: {
        'X-Actor-Id': actorId,
        'X-Actor-Role': role,
        'X-Client-Source': 'DESKTOP',
      },
    });
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);

    const proposals = data.proposals || [];
    const pending = proposals.filter((p) => p.status === 'PENDING_APPROVAL');
    const approved = proposals.filter((p) => p.status === 'APPROVED');

    document.getElementById('pendingCount').textContent = String(pending.length);
    document.getElementById('approvedCount').textContent = String(approved.length);

    if (proposals.length === 0) {
      listEl.innerHTML = '<p class="meta">No proposals found in core-engine queue.</p>';
      return;
    }

    listEl.innerHTML = '';
    for (const p of proposals) {
      const card = document.createElement('div');
      card.className = 'proposal-card' + (p.id === highlightedProposalId ? ' highlighted' : '');
      const statusClass = p.status === 'APPROVED' ? 'approved' : p.status === 'REJECTED' ? 'rejected' : '';
      const amount = p.payload?.amount !== undefined ? `₹${Number(p.payload.amount).toLocaleString('en-IN')}` : '';
      const customer = p.payload?.customerName || p.payload?.customer_name || '';
      const notes = p.payload?.notes || p.payload?.description || '';

      card.innerHTML = `
        <div>
          <span class="badge ${statusClass}">${p.status}</span>
          <span class="badge" style="background: rgba(99,102,241,0.18); color: #a5b4fc; margin-left: 6px;">${p.actionType}</span>
          <div style="margin-top: 8px; font-weight: 600; font-size: 14px;">
            ${customer ? `${customer} — ` : ''}${amount || p.id}
          </div>
          <div class="meta">Store: ${p.storeId} • Source: ${p.source} • Required Role: ${p.requiredRole}</div>
          ${notes ? `<div class="meta">${notes}</div>` : ''}
        </div>
        <div class="actions">
          ${p.status === 'PENDING_APPROVAL' ? `
            <button class="btn btn-approve" data-approve="${p.id}">Approve</button>
            <button class="btn btn-reject" data-reject="${p.id}">Reject</button>
          ` : `<span class="meta">Resolved by ${p.resolvedBy || 'system'}</span>`}
        </div>
      `;
      listEl.appendChild(card);
    }

    listEl.querySelectorAll('[data-approve]').forEach((btn) => {
      btn.addEventListener('click', () => resolveProposal(btn.getAttribute('data-approve'), 'approve'));
    });
    listEl.querySelectorAll('[data-reject]').forEach((btn) => {
      btn.addEventListener('click', () => resolveProposal(btn.getAttribute('data-reject'), 'reject'));
    });
  } catch (err) {
    listEl.innerHTML = `<p class="meta" style="color: #fca5a5;">Error loading queue: ${err.message}</p>`;
  }
}

async function resolveProposal(proposalId, action) {
  const { coreUrl, actorId, role } = getSession();
  const key = makeKey(`desktop_${action}_${proposalId}`);
  try {
    const resp = await fetch(`${coreUrl}/api/v1/approvals/${encodeURIComponent(proposalId)}/${action}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Actor-Id': actorId,
        'X-Actor-Role': role,
        'X-Client-Source': 'DESKTOP',
        'Idempotency-Key': key,
      },
      body: JSON.stringify({
        reason: `${action === 'approve' ? 'Approved' : 'Rejected'} via Windows Desktop Client`,
        idempotencyKey: key,
      }),
    });
    const data = await resp.json();
    if (!resp.ok) {
      showToast(`Denied (${resp.status}): ${data.error || 'Action failed'}`);
      return;
    }
    showToast(`Proposal ${proposalId} ${action === 'approve' ? 'approved & n8n triggered' : 'rejected'}.`);
    await fetchApprovals();
  } catch (err) {
    showToast(`Request error: ${err.message}`);
  }
}

function connectStream() {
  if (eventSource) {
    eventSource.close();
    eventSource = null;
  }
  const { coreUrl, actorId, role } = getSession();
  const statusEl = document.getElementById('sseStatus');
  const qs = new URLSearchParams({ actorId, role, source: 'DESKTOP' });
  eventSource = new EventSource(`${coreUrl}/api/v1/approvals/stream?${qs.toString()}`);

  eventSource.addEventListener('connected', () => {
    statusEl.innerHTML = '<span class="status-dot"></span><span>Live SSE Connected</span>';
  });

  eventSource.addEventListener('proposal.created', (evt) => {
    try {
      const parsed = JSON.parse(evt.data);
      const p = parsed.data?.proposal;
      if (window.dukaanDesktop && p) {
        window.dukaanDesktop.notifyApproval({
          proposalId: p.id,
          title: `Approval Required: ${p.actionType}`,
          body: `${p.payload?.customerName || p.storeId} — ₹${p.payload?.amount || ''}`,
        });
      }
    } catch (_) {}
    fetchApprovals();
  });

  eventSource.addEventListener('proposal.approved', () => fetchApprovals());
  eventSource.addEventListener('proposal.rejected', () => fetchApprovals());

  eventSource.onerror = () => {
    statusEl.innerHTML = '<span class="status-dot" style="background:#f59e0b;"></span><span>Reconnecting SSE...</span>';
  };
}

async function init() {
  if (window.dukaanDesktop) {
    const cfg = await window.dukaanDesktop.getConfig();
    if (cfg.coreEngineUrl) document.getElementById('coreUrlInput').value = cfg.coreEngineUrl;
    if (cfg.actorId) document.getElementById('actorIdInput').value = cfg.actorId;
    if (cfg.actorRole) document.getElementById('actorRoleSelect').value = cfg.actorRole;

    window.dukaanDesktop.onFocusApproval(({ proposalId }) => {
      highlightedProposalId = proposalId;
      fetchApprovals();
    });
  } else {
    const params = new URLSearchParams(window.location.search);
    if (params.get('coreUrl')) document.getElementById('coreUrlInput').value = params.get('coreUrl');
    if (params.get('role')) document.getElementById('actorRoleSelect').value = params.get('role');
  }

  document.getElementById('connectBtn').addEventListener('click', () => {
    connectStream();
    fetchApprovals();
  });
  document.getElementById('refreshBtn').addEventListener('click', fetchApprovals);

  connectStream();
  await fetchApprovals();
}

window.addEventListener('DOMContentLoaded', init);
