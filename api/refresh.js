'use strict';

// Просить GitHub Actions одразу перевірити дані ДТЕК за адресою (коли користувач відкрив застосунок).
// Потрібна змінна середовища GH_DISPATCH_TOKEN (fine-grained токен репозиторію, право Actions: Read and write).
// Захист від зловживань: не частіше ніж раз на 3 хвилини, поки попередній запуск ще йде чи щойно завершився, нічого не робимо.

const REPO = process.env.GH_REPO || 'volodymyrtkachenko-cmyk/moye-svitlo';
const WORKFLOW = 'fetch-address.yml';
const MIN_GAP_MS = 3 * 60 * 1000;

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const token = process.env.GH_DISPATCH_TOKEN;
  if (!token) return res.status(200).json({ ok: false, reason: 'not_configured' });
  const h = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'moye-svitlo-refresh',
  };
  try {
    const list = await fetch(`https://api.github.com/repos/${REPO}/actions/workflows/${WORKFLOW}/runs?per_page=1`, { headers: h });
    if (!list.ok) return res.status(200).json({ ok: false, reason: 'github_' + list.status });
    const last = (await list.json()).workflow_runs?.[0];
    if (last) {
      const age = Date.now() - Date.parse(last.created_at);
      if (last.status !== 'completed') return res.status(200).json({ ok: true, started: false, running: true, since: last.created_at });
      if (age < MIN_GAP_MS) return res.status(200).json({ ok: true, started: false, running: false, recent: true });
    }
    const r = await fetch(`https://api.github.com/repos/${REPO}/actions/workflows/${WORKFLOW}/dispatches`, {
      method: 'POST', headers: { ...h, 'Content-Type': 'application/json' }, body: JSON.stringify({ ref: 'main' }),
    });
    return res.status(200).json({ ok: r.status === 204, started: r.status === 204, status: r.status });
  } catch (e) {
    return res.status(200).json({ ok: false, reason: 'error' });
  }
};
