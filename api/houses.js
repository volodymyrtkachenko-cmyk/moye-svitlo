'use strict';
const { searchLiveHouses, setCorsAndCache } = require('./_lib');

module.exports = async (req, res) => {
  setCorsAndCache(res, 900);
  if (req.method === 'OPTIONS') return res.status(204).end();
  const cityId = Number(req.query?.cityId) || 6;
  const dsoId = Number(req.query?.dsoId) || 301;
  const streetId = Number(req.query?.streetId);
  const q = String(req.query?.q || '');
  if (!Number.isInteger(streetId) || streetId <= 0) {
    return res.status(400).json({ error: 'Missing streetId' });
  }
  try {
    const items = await searchLiveHouses(cityId, dsoId, streetId, q);
    res.status(200).json({ items });
  } catch (err) {
    res.status(502).json({ error: String(err.message || err), items: [] });
  }
};
