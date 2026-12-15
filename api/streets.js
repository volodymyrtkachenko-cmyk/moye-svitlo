'use strict';
const { searchLiveStreets, setCorsAndCache } = require('./_lib');

module.exports = async (req, res) => {
  setCorsAndCache(res, 900);
  if (req.method === 'OPTIONS') return res.status(204).end();
  const cityId = Number(req.query?.cityId) || 6;
  const q = String(req.query?.q || '');
  const dso = ['all', '301', '303'].includes(req.query?.dso) ? req.query.dso : 'all';
  const csv301 = String(req.query?.cityIds301 || '');
  const csv303 = String(req.query?.cityIds303 || '');
  try {
    const items = await searchLiveStreets(cityId, q, dso, csv301, csv303);
    res.status(200).json({ items });
  } catch (err) {
    res.status(502).json({ error: String(err.message || err), items: [] });
  }
};
