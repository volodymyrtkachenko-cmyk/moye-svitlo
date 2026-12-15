'use strict';
const { searchLocalCities, setCorsAndCache } = require('./_lib');

module.exports = (req, res) => {
  setCorsAndCache(res, 900);
  if (req.method === 'OPTIONS') return res.status(204).end();
  const q = String(req.query?.q || '');
  res.status(200).json({ items: searchLocalCities(q) });
};
