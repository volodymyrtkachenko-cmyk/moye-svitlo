'use strict';
const { resolveLiveGroup, setCorsAndCache } = require('./_lib');

module.exports = async (req, res) => {
  setCorsAndCache(res, 3600);
  if (req.method === 'OPTIONS') return res.status(204).end();
  const cityId = Number(req.query?.cityId) || 6;
  const dsoId = Number(req.query?.dsoId) || 301;
  const streetId = Number(req.query?.streetId);
  const houseId = Number(req.query?.houseId);
  if (!Number.isInteger(streetId) || !Number.isInteger(houseId)) {
    return res.status(400).json({ error: 'Missing streetId or houseId' });
  }
  try {
    const data = await resolveLiveGroup(cityId, dsoId, streetId, houseId);
    res.status(200).json(data);
  } catch (err) {
    res.status(502).json({ error: String(err.message || err) });
  }
};
