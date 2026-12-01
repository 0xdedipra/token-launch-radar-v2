/* Token Launch Radar v2 — renders window.RADAR (written by main.ts as ../data.js). No network. */
(function () {
  'use strict';
  var R = window.RADAR;
  if (!R) return;
  var $ = function (id) { return document.getElementById(id); };
  var esc = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };
  var money = function (n) {
    if (n == null) return '—';
    if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (n >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
    return '$' + Math.round(n);
  };
  var pct = function (n) { return n == null ? '—' : (n > 0 ? '+' : '') + n.toFixed(1) + '%'; };
  var mult = function (n) { return n == null ? '—' : n.toFixed(3) + 'x'; };

  $('asof').textContent = R.as_of;
  $('modelver').textContent = R.model_version;

  /* ---- integrity / KPI strip ---- */
  var s = R.stats;
  var kpis = [
    [s.protocols_total, 'protocols accounted for'],
    [s.ranked, 'pre-token ranked'],
    [s.set_aside, 'set aside at market'],
    [s.products, 'products screened aside'],
    [s.watchlist_covered + '/' + s.watchlist_total, 'watchlist covered'],
    [s.peers, 'peers the model fitted on']
  ];
  $('kpis').innerHTML = kpis.map(function (k) {
    return '<span class="kpi"><b>' + esc(k[0]) + '</b>' + esc(k[1]) + '</span>';
  }).join('');

  /* ---- controls ---- */
  var state = { q: '', lane: 'all', cat: '', sort: 'implied', sel: null };
  var cats = [];
  R.rows.forEach(function (r) { if (r.category && cats.indexOf(r.category) < 0) cats.push(r.category); });
  R.products.forEach(function (r) { if (r.category && cats.indexOf(r.category) < 0) cats.push(r.category); });
  cats.sort();
  $('cat').innerHTML = '<option value="">All categories</option>' + cats.map(function (c) {
    return '<option value="' + esc(c) + '">' + esc(c) + '</option>';
  }).join('');

  var SORTS = {
    implied: function (a, b) { return b.implied_value_usd - a.implied_value_usd || a.rank - b.rank; },
    tvl: function (a, b) { return b.tvl_usd - a.tvl_usd || a.rank - b.rank; },
    growth: function (a, b) { return (b.change_7d == null ? -1e18 : b.change_7d) - (a.change_7d == null ? -1e18 : a.change_7d) || a.rank - b.rank; },
    odds: function (a, b) { return b.odds - a.odds || a.rank - b.rank; },
    age: function (a, b) { return (b.age_years == null ? -1 : b.age_years) - (a.age_years == null ? -1 : a.age_years) || a.rank - b.rank; }
  };

  function boardRows() {
    var q = state.q.toLowerCase();
    return R.rows.filter(function (r) {
      if (state.lane === 'watchlist' && r.lane !== 'watchlist') return false;
      if (state.lane === 'early' && r.lane !== 'early') return false;
      if (state.cat && r.category !== state.cat) return false;
      if (q && r.name.toLowerCase().indexOf(q) < 0 && r.slug.indexOf(q) < 0) return false;
      return true;
    }).sort(SORTS[state.sort]);
  }

  function asideRows(list) {
    var q = state.q.toLowerCase();
    return list.filter(function (r) {
      if (q && r.name.toLowerCase().indexOf(q) < 0 && r.slug.indexOf(q) < 0) return false;
      return true;
    });
  }

  function productRows() {
    var q = state.q.toLowerCase();
    return R.products.filter(function (r) {
      if (state.cat && r.category !== state.cat) return false;
      if (q && r.name.toLowerCase().indexOf(q) < 0 && r.slug.indexOf(q) < 0 && (r.category || '').toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
  }

  function render() {
    var head = $('boardhead'), body = $('boardbody');
    if (state.lane === 'aside') {
      var rows = asideRows(R.setAside);
      head.innerHTML = '<tr><th class="l">Protocol</th><th class="l">Symbol</th><th>Market cap</th><th class="l">Why set aside</th></tr>';
      body.innerHTML = rows.length ? rows.map(function (r) {
        return '<tr data-slug="' + esc(r.slug) + '"><td class="l name">' + esc(r.name) + '<span class="slug">' + esc(r.slug) + '</span></td>' +
          '<td class="l"><span class="sym">' + esc(r.symbol || '—') + '</span></td><td>' + money(r.mcap_usd) + '</td>' +
          '<td class="l">' + esc(r.reason) + '</td></tr>';
      }).join('') : '<tr><td class="empty" colspan="4">No set-aside protocol matches.</td></tr>';
      $('count').textContent = rows.length + ' live-token protocols, priced at market';
      return;
    }
    if (state.lane === 'products') {
      var prows = productRows();
      head.innerHTML = '<tr><th class="l">Protocol</th><th class="l">Category</th><th>TVL</th><th class="l">Why screened aside</th></tr>';
      body.innerHTML = prows.length ? prows.map(function (r) {
        return '<tr data-slug="' + esc(r.slug) + '"><td class="l name">' + esc(r.name) + '<span class="slug">' + esc(r.slug) + '</span></td>' +
          '<td class="l">' + esc(r.category || '—') + '</td><td>' + money(r.tvl_usd) + '</td>' +
          '<td class="l">' + esc(r.reason) + '</td></tr>';
      }).join('') : '<tr><td class="empty" colspan="4">No screened product matches.</td></tr>';
      $('count').textContent = prows.length + ' wrapped, staked or exchange products, screened aside';
      return;
    }
    var list = boardRows();
    head.innerHTML = '<tr><th>#</th><th class="l">Protocol</th><th class="l">Category</th><th>TVL</th><th>7d</th><th>Multiple</th><th>Implied value</th><th>Odds</th><th>Age</th><th class="l">Lane</th></tr>';
    body.innerHTML = list.length ? list.map(function (r) {
      var g = r.change_7d;
      return '<tr data-slug="' + esc(r.slug) + '"' + (state.sel === r.slug ? ' class="sel"' : '') + '>' +
        '<td>' + r.rank + '</td>' +
        '<td class="l name">' + esc(r.name) + '<span class="slug">' + esc(r.slug) + ' · ' + esc(r.chains.slice(0, 3).join(', ') || '—') + '</span></td>' +
        '<td class="l">' + esc(r.category || '—') + '</td>' +
        '<td>' + money(r.tvl_usd) + '</td>' +
        '<td class="' + (g == null ? '' : g >= 0 ? 'pos' : 'neg') + '">' + pct(g) + '</td>' +
        '<td>' + mult(r.multiple) + '</td>' +
        '<td><b>' + money(r.implied_value_usd) + '</b></td>' +
        '<td>' + Math.round(r.odds * 100) + '%</td>' +
        '<td>' + (r.age_years == null ? '—' : r.age_years.toFixed(1) + 'y') + '</td>' +
        '<td class="l"><span class="lane ' + (r.lane === 'watchlist' ? '' : 'early') + '">' + r.lane + '</span></td></tr>';
    }).join('') : '<tr><td class="empty" colspan="10">No ranked protocol matches.</td></tr>';
    $('count').textContent = list.length + ' of ' + R.rows.length + ' ranked protocols';
  }

  /* ---- held-out validation strip ---- */
  var v = R.validation;
  $('terms').innerHTML = v.terms.map(function (t) {
    var a = t.held_out.fit_a_test_b, b = t.held_out.fit_b_test_a;
    return '<div class="term' + (t.kept ? ' kept' : '') + '"><span class="t">' + esc(t.label) + '</span> — ' +
      '<span class="verdict">' + (t.kept ? 'KEPT' : 'REJECTED') + '</span>' +
      '<span class="errs">held-out error, fit A test B: ' + a.without.toFixed(3) + ' → ' + a.with.toFixed(3) +
      ' · fit B test A: ' + b.without.toFixed(3) + ' → ' + b.with.toFixed(3) + ' (median abs log error)</span></div>';
  }).join('');
  $('detline').innerHTML = 'Peers split by slug-hash parity: <b>' + v.half_a + ' / ' + v.half_b + '</b> of ' + v.peers +
    ' peers. A term is kept only if it lowers the held-out error in <b>both</b> directions — the noise control is in the list to prove the test can say no. ' +
    'This board is <b>deterministic</b>: no clock, no randomness, two runs write identical bytes.';

  /* ---- detail panel ---- */
  var FACTOR_LABELS = { growth: 'growth factor', age: 'age factor', breadth: 'breadth factor', noise: 'noise factor', size: 'size factor' };
  function showDetail(slug) {
    var box = $('detail');
    var prod = R.products.filter(function (r) { return r.slug === slug; })[0];
    if (state.lane === 'products' && prod) {
      box.innerHTML = '<h3>' + esc(prod.name) + '</h3><p class="sub">' + esc(prod.slug) + ' · product, screened aside</p>' +
        '<dl><dt>Category</dt><dd>' + esc(prod.category || '—') + '</dd>' +
        '<dt>TVL</dt><dd class="implied">' + money(prod.tvl_usd) + '</dd></dl>' +
        '<p class="reason">' + esc(prod.reason) + '</p>' +
        '<p class="hint">The model prices launches that have not happened yet. A product of a token that already trades has no launch to price, so it is accounted for here instead of ranked.</p>';
      return;
    }
    var aside = R.setAside.filter(function (r) { return r.slug === slug; })[0];
    if (state.lane === 'aside' && aside) {
      box.innerHTML = '<h3>' + esc(aside.name) + '</h3><p class="sub">' + esc(aside.slug) + ' · live token, set aside</p>' +
        '<dl><dt>Symbol</dt><dd>' + esc(aside.symbol || '—') + '</dd>' +
        '<dt>Market cap</dt><dd class="implied">' + money(aside.mcap_usd) + '</dd></dl>' +
        '<p class="reason">' + esc(aside.reason) + '</p>' +
        '<p class="hint">The model never ranks a protocol that already trades: its market cap is the market\'s own verdict, shown as-is.</p>';
      return;
    }
    var r = R.rows.filter(function (x) { return x.slug === slug; })[0];
    if (!r) return;
    state.sel = slug;
    var frows = Object.keys(r.factors).map(function (k) {
      return '<dt>' + esc(FACTOR_LABELS[k] || k) + '</dt><dd>x' + r.factors[k].toFixed(3) + '</dd>';
    }).join('');
    box.innerHTML = '<h3>' + esc(r.name) + '</h3>' +
      '<p class="sub">#' + r.rank + ' · ' + esc(r.slug) + ' · ' + esc(r.category || 'uncategorised') + ' · lane: ' + r.lane + '</p>' +
      '<dl>' +
      '<dt>TVL</dt><dd>' + money(r.tvl_usd) + '</dd>' +
      '<dt>Category multiple</dt><dd>x' + r.multiple.toFixed(3) + '</dd>' + frows +
      '<dt>Implied value</dt><dd class="implied">' + money(r.implied_value_usd) + '</dd>' +
      '<dt>Launch odds</dt><dd>' + Math.round(r.odds * 100) + '%</dd>' +
      '<dt>Age</dt><dd>' + (r.age_years == null ? 'not recorded' : r.age_years.toFixed(2) + ' years') + '</dd>' +
      '<dt>7d TVL change</dt><dd>' + pct(r.change_7d) + '</dd>' +
      '<dt>Chains</dt><dd>' + esc(r.chains.join(', ') || '—') + '</dd>' +
      '<dt>Listed</dt><dd>' + esc(r.listed_at || '—') + '</dd>' +
      '</dl>' +
      '<h4>Farm plan</h4><ol>' + r.farm_steps.map(function (st) { return '<li>' + esc(st) + '</li>'; }).join('') + '</ol>';
    render();
  }
  $('boardbody').addEventListener('click', function (e) {
    var tr = e.target.closest ? e.target.closest('tr[data-slug]') : null;
    if (tr) showDetail(tr.getAttribute('data-slug'));
  });

  $('q').addEventListener('input', function (e) { state.q = e.target.value; render(); });
  $('lane').addEventListener('change', function (e) { state.lane = e.target.value; state.sel = null; render(); });
  $('cat').addEventListener('change', function (e) { state.cat = e.target.value; render(); });
  $('sort').addEventListener('change', function (e) { state.sort = e.target.value; render(); });
  render();
})();
