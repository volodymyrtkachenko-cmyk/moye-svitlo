'use strict';
const { getSchedulePayload, setCorsAndCache } = require('./_lib');

module.exports = async (req, res) => {
  setCorsAndCache(res, 120);
  if (req.method === 'OPTIONS') return res.status(204).end();
  try {
    const data = await getSchedulePayload();
    res.status(200).json(data);
  } catch (err) {
    res.status(502).json({ error: String(err.message || err) });
  }
};
