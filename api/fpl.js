const ALLOWED = new Set(['bootstrap-static', 'fixtures']);

module.exports = async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const path = url.searchParams.get('path') || 'bootstrap-static';
  if (!ALLOWED.has(path)) {
    res.status(400).json({ error: 'Unknown path' });
    return;
  }
  try {
    const upstream = await fetch(`https://fantasy.premierleague.com/api/${path}/`, {
      headers: { 'User-Agent': 'FPL-Dashboard/1.0' },
    });
    if (!upstream.ok) {
      res.status(502).json({ error: `Upstream returned ${upstream.status}` });
      return;
    }
    const data = await upstream.json();
    res.setHeader('Cache-Control', 's-maxage=300, stale-while-revalidate=600');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.status(200).send(JSON.stringify(data));
  } catch (err) {
    res.status(502).json({ error: 'Failed to reach FPL API' });
  }
};
