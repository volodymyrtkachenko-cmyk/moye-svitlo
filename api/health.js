'use strict';
const { loadOblastCities, setCorsAndCache } = require('./_lib');

module.exports = (req, res) => {
  setCorsAndCache(res, 60);
  if (req.method === 'OPTIONS') return res.status(204).end();
  const { cities } = loadOblastCities();
  res.status(200).json({
    ok: true,
    mode: 'live',
    regionId: 3,
    oblastCitiesCount: cities.length,
    defaultCity: { id: 6, value: 'м. Дніпро' },
  });
};
