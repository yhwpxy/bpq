// src/web/layout.mjs — HTML 布局、样式与展示辅助（v2：多角色导航 + 响应式；UI 视觉升级 2026-12-28）
export const BASE_CSS = `
  :root {
    --brand:#4f46e5; --brand-2:#7c3aed; --brand-dark:#3730a3; --brand-soft:#eef2ff;
    --accent:#0ea5e9; --mint:#10b981; --rose:#e11d48;
    --bg:#f6f7fb; --card:#ffffff; --text:#0f172a; --body:#334155; --muted:#64748b;
    --line:#e6e8f0; --line-2:#eef0f7;
    --ok:#047857; --ok-bg:#ecfdf5; --warn:#b45309; --warn-bg:#fffbeb; --bad:#b91c1c; --bad-bg:#fef2f2;
    --radius:20px; --radius-sm:12px;
    --shadow-sm:0 1px 2px rgba(16,24,40,.05);
    --shadow:0 2px 6px rgba(23,32,64,.05), 0 12px 28px -18px rgba(23,32,64,.22);
    --shadow-lg:0 22px 44px -24px rgba(30,27,75,.35), 0 4px 10px rgba(23,32,64,.05);
  }
  * { box-sizing:border-box; }
  html { -webkit-text-size-adjust:100%; }
  body {
    margin:0; min-height:100vh; display:flex; flex-direction:column;
    color:var(--body); line-height:1.65; font-size:15px;
    font-family:"Inter","Segoe UI","PingFang SC","Microsoft YaHei","Noto Sans SC",system-ui,-apple-system,sans-serif;
    background:
      radial-gradient(900px 420px at 100% -10%, rgba(79,70,229,.09), transparent 60%),
      radial-gradient(760px 360px at -5% 0%, rgba(124,58,237,.06), transparent 55%),
      var(--bg);
    -webkit-font-smoothing:antialiased;
  }
  a { color:var(--brand); text-decoration:none; }
  a:hover { text-decoration:underline; text-underline-offset:3px; }

  /* ---------- 顶栏 ---------- */
  header.top {
    position:sticky; top:0; z-index:20; flex-shrink:0;
    background:rgba(255,255,255,.86); backdrop-filter:saturate(180%) blur(16px);
    border-bottom:1px solid rgba(226,230,242,.85);
  }
  header.top .wrap { max-width:1200px; margin:0 auto; padding:0 28px; height:68px; display:flex; align-items:center; gap:34px; }
  header.top a.brand { display:inline-flex; align-items:center; gap:11px; color:var(--text); font-weight:800; font-size:17.5px; letter-spacing:.2px; text-decoration:none; white-space:nowrap; flex-shrink:0; }
  header.top a.brand:hover { text-decoration:none; }
  header.top .logo-mark {
    width:36px; height:36px; border-radius:11px; display:grid; place-items:center; color:#fff; font-size:17px; font-weight:800;
    background:linear-gradient(135deg,#4f46e5 0%,#6366f1 45%,#a855f7 100%);
    box-shadow:0 8px 16px -8px rgba(79,70,229,.75), inset 0 1px 0 rgba(255,255,255,.4);
  }
  header.top .brand-text { display:flex; flex-direction:column; line-height:1.18; }
  header.top .brand-text small { font-size:10px; font-weight:650; color:var(--muted); letter-spacing:.9px; }
  header.top nav.nav { display:flex; align-items:center; gap:6px; flex-wrap:wrap; min-width:0; }
  header.top nav.nav a { color:var(--body); padding:8px 14px; border-radius:999px; font-weight:600; font-size:14px; text-decoration:none; transition:background .15s,color .15s; white-space:nowrap; }
  header.top nav.nav a:hover { background:#f1f4fb; color:var(--text); text-decoration:none; }
  header.top nav.nav a.active { background:var(--brand-soft); color:var(--brand-dark); font-weight:700; }
  header.top .user {
    margin-left:auto; flex-shrink:0; display:inline-flex; align-items:center; gap:6px;
    font-size:12.5px; color:var(--body); background:#f5f7fc; border:1px solid var(--line); border-radius:999px; padding:5px 7px 5px 14px; white-space:nowrap;
  }
  header.top .user a { color:var(--brand-dark); padding:4px 11px; border-radius:999px; font-weight:650; text-decoration:none; background:#fff; border:1px solid var(--line-2); transition:background .15s,border-color .15s; }
  header.top .user a:hover { background:var(--brand-soft); border-color:#dbe2ff; text-decoration:none; }

  /* ---------- 布局 ---------- */
  .container { width:100%; max-width:1200px; margin:28px auto 0; padding:0 28px 88px; flex:1 0 auto; }
  .card { background:var(--card); border:1px solid var(--line); border-radius:var(--radius); padding:22px 24px; margin-bottom:20px; box-shadow:var(--shadow-sm); }
  .card h2 { margin:0 0 14px; font-size:18px; font-weight:750; color:var(--text); letter-spacing:-.2px; }
  .section-title { font-size:17px; font-weight:800; color:var(--text); margin:6px 0 10px; letter-spacing:-.1px; }
  .row { display:flex; gap:10px; flex-wrap:wrap; align-items:center; }
  .row.between { justify-content:space-between; }
  .split { display:grid; grid-template-columns:1.12fr .88fr; gap:22px; align-items:start; }
  .muted { color:var(--muted); font-size:13px; }
  .empty-state { display:flex; flex-direction:column; align-items:center; justify-content:center; gap:10px; padding:34px 16px 30px; color:var(--muted); font-size:13.5px; text-align:center; }
  .empty-state .empty-ico { width:48px; height:48px; border-radius:16px; display:grid; place-items:center; font-size:22px; background:linear-gradient(135deg,#eef2ff,#ede9fe); border:1px solid #e0e7ff; }

  /* ---------- 首页 Hero ---------- */
  .hero {
    position:relative; overflow:hidden; color:#fff; border-radius:24px; padding:46px 44px 42px; margin-bottom:22px;
    background:linear-gradient(125deg,#312e81 0%,#4338ca 42%,#6366f1 72%,#8b5cf6 100%);
    box-shadow:0 26px 50px -28px rgba(49,46,129,.75);
  }
  .hero::before {
    content:""; position:absolute; inset:0; pointer-events:none; opacity:.55;
    background-image:linear-gradient(rgba(255,255,255,.07) 1px,transparent 1px),linear-gradient(90deg,rgba(255,255,255,.07) 1px,transparent 1px);
    background-size:44px 44px;
    -webkit-mask-image:radial-gradient(640px 320px at 85% 0%,#000 0%,transparent 78%);
    mask-image:radial-gradient(640px 320px at 85% 0%,#000 0%,transparent 78%);
  }
  .hero::after {
    content:""; position:absolute; right:-90px; top:-150px; width:400px; height:400px; border-radius:50%;
    background:radial-gradient(circle at 35% 35%, rgba(255,255,255,.30), rgba(255,255,255,.06) 45%, transparent 70%);
    pointer-events:none;
  }
  .hero > * { position:relative; z-index:1; }
  .hero .hero-tag {
    display:inline-flex; align-items:center; gap:7px; font-size:12px; font-weight:650; letter-spacing:.4px; color:#e0e7ff;
    background:rgba(255,255,255,.12); border:1px solid rgba(255,255,255,.25); border-radius:999px; padding:5px 13px; backdrop-filter:blur(6px);
  }
  .hero .hero-tag::before { content:""; width:6px; height:6px; border-radius:50%; background:#a5b4fc; box-shadow:0 0 0 3px rgba(165,180,252,.25); }
  .hero h1 { margin:16px 0 12px; font-size:36px; line-height:1.18; font-weight:850; letter-spacing:-1px; }
  .hero h1 .grad { background:linear-gradient(120deg,#ffffff 10%,#c7d2fe 55%,#f5d0fe 100%); -webkit-background-clip:text; background-clip:text; color:transparent; }
  .hero p { margin:0; max-width:580px; color:rgba(238,242,255,.88); line-height:1.75; font-size:15px; }
  .hero .cta { margin-top:24px; display:flex; gap:12px; flex-wrap:wrap; }
  .hero .btn { background:#fff; color:var(--brand-dark); box-shadow:0 12px 26px -14px rgba(0,0,0,.45); }
  .hero .btn:hover { background:#f5f3ff; color:var(--brand-dark); }
  .hero .btn.ghost { background:rgba(255,255,255,.10); color:#fff; border-color:rgba(255,255,255,.45); box-shadow:none; backdrop-filter:blur(6px); }
  .hero .btn.ghost:hover { background:rgba(255,255,255,.2); color:#fff; }

  /* ---------- 统计卡 ---------- */
  .stats { display:grid; grid-template-columns:repeat(auto-fit,minmax(170px,1fr)); gap:16px; margin-bottom:22px; }
  .stat { position:relative; background:var(--card); border:1px solid var(--line); border-radius:16px; padding:18px 20px; box-shadow:var(--shadow-sm); transition:transform .18s,box-shadow .18s,border-color .18s; }
  .stat:hover { transform:translateY(-2px); box-shadow:var(--shadow); border-color:#d7dcfb; }
  .stat::before { content:""; position:absolute; left:20px; top:0; width:34px; height:3px; border-radius:0 0 4px 4px; background:linear-gradient(90deg,var(--brand),var(--brand-2)); }
  .stat .num { font-size:26px; font-weight:850; letter-spacing:-.6px; color:var(--brand-dark); font-variant-numeric:tabular-nums; }
  .stat .lbl { color:var(--muted); font-size:12.5px; margin-top:2px; font-weight:600; }

  /* ---------- 按钮 ---------- */
  .btn {
    display:inline-flex; align-items:center; justify-content:center; gap:6px; border:none; cursor:pointer; text-decoration:none;
    background:linear-gradient(135deg,var(--brand) 0%,#6366f1 55%,var(--brand-2) 100%); color:#fff;
    padding:11px 20px; border-radius:12px; font-size:13.5px; font-weight:700; line-height:1.25; letter-spacing:.1px;
    box-shadow:0 10px 20px -12px rgba(79,70,229,.8); transition:transform .15s,box-shadow .15s,filter .15s;
    font-family:inherit;
  }
  .btn:hover { text-decoration:none; color:#fff; transform:translateY(-1px); box-shadow:0 14px 26px -12px rgba(79,70,229,.85); filter:brightness(1.04); }
  .btn:active { transform:translateY(0); }
  .btn.ghost { background:#fff; color:var(--brand-dark); border:1px solid #d6dcfb; box-shadow:var(--shadow-sm); }
  .btn.ghost:hover { color:var(--brand-dark); background:var(--brand-soft); border-color:#c7d0fb; }
  .btn.small { padding:7px 13px; font-size:12.5px; border-radius:10px; box-shadow:none; }
  .btn.danger { background:linear-gradient(135deg,#ef4444,#e11d48); box-shadow:0 10px 20px -12px rgba(225,29,72,.7); }
  .btn.warn { background:linear-gradient(135deg,#f59e0b,#d97706); box-shadow:0 10px 20px -12px rgba(217,119,6,.6); }
  .btn.gray { background:#64748b; box-shadow:none; }

  /* ---------- 搜索栏 ---------- */
  form.search { display:flex; gap:10px; flex-wrap:wrap; align-items:center; }
  form.search input[type=text], form.search input[type=number], form.search select { margin:0; flex:1 1 130px; min-width:0; }
  form.search input[name=keyword] { flex:2 1 250px; }
  form.search button {
    flex:0 0 auto; border:none; cursor:pointer; font-family:inherit; color:#fff; font-size:13.5px; font-weight:700; letter-spacing:.1px;
    padding:11px 24px; border-radius:11px; background:linear-gradient(135deg,var(--brand) 0%,#6366f1 55%,var(--brand-2) 100%);
    box-shadow:0 10px 20px -12px rgba(79,70,229,.8); transition:transform .15s,filter .15s;
  }
  form.search button:hover { transform:translateY(-1px); filter:brightness(1.05); }
  form.search button:active { transform:translateY(0); }

  /* ---------- 商品网格 ---------- */
  .grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(250px,1fr)); gap:20px; }
  .product {
    background:var(--card); border:1px solid var(--line); border-radius:var(--radius); overflow:hidden; display:flex; flex-direction:column;
    box-shadow:var(--shadow-sm); transition:transform .18s,box-shadow .18s,border-color .18s;
  }
  .product:hover { transform:translateY(-4px); box-shadow:var(--shadow-lg); border-color:#d5dcfb; }
  .product .body { padding:15px 17px 6px; display:flex; flex-direction:column; gap:6px; flex:1; }
  .product h3 { margin:0; font-size:15.5px; line-height:1.45; font-weight:750; }
  .product h3 a { color:var(--text); text-decoration:none; }
  .product h3 a:hover { color:var(--brand); text-decoration:none; }
  .product .price { color:var(--rose); font-weight:850; font-size:20px; letter-spacing:-.3px; font-variant-numeric:tabular-nums; }
  .product .meta { color:var(--muted); font-size:12px; line-height:1.55; }
  .product .actions { margin-top:auto; display:flex; gap:9px; padding:11px 17px 17px; align-items:stretch; }
  .product .actions .add-form { flex:1; display:flex; margin:0; }
  .product .actions .add-form .btn { flex:1; }
  .cover {
    position:relative; height:156px; overflow:hidden; display:flex; align-items:center; justify-content:center; font-size:46px;
    background:linear-gradient(135deg,#eef2ff 0%,#e0e7ff 45%,#ede9fe 100%);
  }
  .cover .emoji {
    width:74px; height:74px; border-radius:22px; display:grid; place-items:center; font-size:38px; line-height:1;
    background:rgba(255,255,255,.78); border:1px solid rgba(255,255,255,.9);
    box-shadow:0 12px 24px -16px rgba(30,27,75,.45), inset 0 1px 0 #fff; transition:transform .25s ease;
  }
  .product:hover .cover .emoji { transform:translateY(-3px) scale(1.04); }
  .cover.tone-blue { background:linear-gradient(135deg,#e0f2fe,#dbeafe 55%,#e0e7ff); }
  .cover.tone-emerald { background:linear-gradient(135deg,#d1fae5,#ecfdf5 55%,#e0f7ef); }
  .cover.tone-amber { background:linear-gradient(135deg,#fef3c7,#ffedd5 55%,#fde68a); }
  .cover.tone-violet { background:linear-gradient(135deg,#ede9fe,#f5f3ff 55%,#e9d5ff); }
  .cover.tone-rose { background:linear-gradient(135deg,#ffe4e6,#fff1f2 55%,#fecdd3); }
  .cover.tone-pink { background:linear-gradient(135deg,#fce7f3,#fdf2f8 55%,#fbcfe8); }
  .cover.tone-indigo { background:linear-gradient(135deg,#e0e7ff,#eef2ff 55%,#c7d2fe); }
  .cover.tone-fuchsia { background:linear-gradient(135deg,#fae8ff,#fdf4ff 55%,#f0abfc); }
  .cover.tone-teal { background:linear-gradient(135deg,#ccfbf1,#f0fdfa 55%,#99f6e4); }
  .cover.tone-sky { background:linear-gradient(135deg,#e0f2fe,#f0f9ff 55%,#bae6fd); }
  .cover.tone-orange { background:linear-gradient(135deg,#ffedd5,#fff7ed 55%,#fed7aa); }
  .cover.tone-slate { background:linear-gradient(135deg,#f1f5f9,#f8fafc 55%,#e2e8f0); }
  .cover img { width:100%; height:100%; object-fit:cover; display:block; transition:transform .35s ease; }
  .product:hover .cover img { transform:scale(1.045); }
  .quick-cats { display:flex; gap:8px; flex-wrap:wrap; margin:0 0 18px; }
  .chip-link {
    display:inline-flex; align-items:center; padding:7px 14px; border-radius:999px; font-size:13px; font-weight:600;
    color:var(--body); background:#fff; border:1px solid var(--line); box-shadow:var(--shadow-sm); text-decoration:none; transition:all .15s;
  }
  .chip-link:hover { color:var(--brand-dark); border-color:#c9d4fb; background:var(--brand-soft); text-decoration:none; }
  .chip-link.active { color:#fff; background:linear-gradient(135deg,var(--brand),var(--brand-2)); border-color:transparent; }
  .empty { padding:28px; text-align:center; color:var(--muted); background:#fafbff; border:1px dashed #dbe1f2; border-radius:16px; }

  /* ---------- 详情页 / 图片 ---------- */
  .gallery { display:flex; gap:10px; flex-wrap:wrap; margin-bottom:14px; }
  .gallery img { width:124px; height:92px; object-fit:cover; border-radius:12px; border:1px solid var(--line); box-shadow:var(--shadow-sm); }
  .gallery .main { width:100%; max-width:440px; height:272px; }
  .gallery .cover.main { border-radius:16px; font-size:72px; }
  .thumbs { display:flex; gap:8px; flex-wrap:wrap; margin-bottom:10px; }
  .thumbs img { width:88px; height:66px; object-fit:cover; border-radius:10px; border:1px solid var(--line); }
  .stars { color:#f59e0b; letter-spacing:1.5px; }

  /* ---------- 表格 ---------- */
  table { width:100%; border-collapse:separate; border-spacing:0; background:var(--card); border:1px solid var(--line); border-radius:14px; overflow:hidden; box-shadow:var(--shadow-sm); margin-bottom:14px; }
  th, td { text-align:left; padding:11px 14px; border-bottom:1px solid var(--line-2); font-size:13.5px; vertical-align:middle; }
  th { background:linear-gradient(180deg,#f7f9ff,#eef2fd); color:#475569; font-size:12px; font-weight:700; letter-spacing:.02em; white-space:nowrap; }
  tr:last-child td { border-bottom:0; }
  table tr:hover td { background:#fafbff; }
  td input[type=text], td input[type=number], td select { margin-bottom:0; }

  /* ---------- 表单 ---------- */
  label { display:block; font-size:13px; margin-bottom:6px; font-weight:650; color:#334155; }
  input[type=text], input[type=number], input[type=password], input[type=email], select, textarea {
    width:100%; padding:10px 12px; border:1px solid #d6dbea; border-radius:10px; font-size:14px; margin-bottom:12px;
    background:#fff; color:var(--text); font-family:inherit; transition:border-color .15s,box-shadow .15s;
  }
  input:focus, select:focus, textarea:focus { outline:none; border-color:#818cf8; box-shadow:0 0 0 4px rgba(99,102,241,.14); }
  textarea { min-height:84px; resize:vertical; }
  .form-grid { display:grid; grid-template-columns:1fr 1fr; gap:0 14px; }
  form.inline, form[style*="margin:0"] { margin:0; }

  /* ---------- 提示 / 状态 ---------- */
  .alert { padding:12px 16px; border-radius:12px; margin-bottom:14px; font-size:13.5px; border:1px solid transparent; line-height:1.65; }
  .alert.err { background:var(--bad-bg); color:var(--bad); border-color:#fecaca; }
  .alert.ok { background:var(--ok-bg); color:var(--ok); border-color:#a7f3d0; }
  .alert.info { background:#eff6ff; color:#1d4ed8; border-color:#bfdbfe; }
  .status { display:inline-flex; align-items:center; gap:4px; padding:3px 10px; border-radius:999px; font-size:11.5px; font-weight:750; white-space:nowrap; border:1px solid transparent; }
  .st-pending_payment { background:#fff7ed; color:#c2410c; border-color:#fed7aa; }
  .st-paid { background:#eff6ff; color:#1d4ed8; border-color:#bfdbfe; }
  .st-pending_delivery { background:#f5f3ff; color:#6d28d9; border-color:#ddd6fe; }
  .st-completed { background:#ecfdf5; color:#047857; border-color:#a7f3d0; }
  .st-after_sale { background:#fef2f2; color:#b91c1c; border-color:#fecaca; }
  .st-cancelled { background:#f1f5f9; color:#475569; border-color:#e2e8f0; }
  .st-published { background:#ecfdf5; color:#047857; border-color:#a7f3d0; }
  .st-pending_review { background:#fffbeb; color:#b45309; border-color:#fde68a; }
  .st-off_shelf { background:#f1f5f9; color:#475569; border-color:#e2e8f0; }
  .st-rejected { background:#fef2f2; color:#b91c1c; border-color:#fecaca; }
  .st-open { background:#fef2f2; color:#b91c1c; border-color:#fecaca; }
  .st-resolved { background:#ecfdf5; color:#047857; border-color:#a7f3d0; }

  /* ---------- 图表 / 时间线 / 消息 ---------- */
  .bars { display:flex; align-items:flex-end; gap:12px; height:140px; padding:10px 6px 0; }
  .bars .col { flex:1; display:flex; flex-direction:column; align-items:center; justify-content:flex-end; height:100%; }
  .bars .bar { width:64%; background:linear-gradient(180deg,#818cf8,#4f46e5); border-radius:8px 8px 2px 2px; min-height:4px; box-shadow:0 8px 14px -10px rgba(79,70,229,.7); }
  .bars .lbl { font-size:11px; color:var(--muted); margin-top:6px; white-space:nowrap; }
  .timeline { list-style:none; padding:0; margin:0; }
  .timeline li { padding:9px 0; border-bottom:1px dashed var(--line); font-size:13px; }
  .msg { padding:10px 14px; border-radius:16px; margin-bottom:8px; max-width:82%; font-size:13.5px; line-height:1.6; }
  .msg.me { background:linear-gradient(135deg,#4f46e5,#6366f1); color:#fff; margin-left:auto; border-bottom-right-radius:4px; }
  .msg.other { background:#fff; border:1px solid var(--line); border-bottom-left-radius:4px; }
  .msg .who { font-size:11px; opacity:.75; margin-bottom:2px; }

  /* ---------- 页脚（极简浅色 · 贴底 + 充足留白） ---------- */
  footer.foot { margin-top:auto; flex-shrink:0; border-top:1px solid var(--line); background:rgba(255,255,255,.5); color:var(--muted); font-size:12.5px; }
  footer.foot .wrap { max-width:1200px; margin:0 auto; padding:28px 28px 34px; display:flex; justify-content:space-between; gap:14px; flex-wrap:wrap; align-items:center; }
  footer.foot a { color:var(--muted); font-weight:600; }
  footer.foot a:hover { color:var(--brand-dark); text-decoration:none; }

  @media (max-width: 1040px) {
    header.top .wrap { gap:18px; padding:0 20px; }
    header.top nav.nav { gap:2px; }
    header.top nav.nav a { padding:7px 10px; font-size:13.5px; }
  }
  @media (max-width: 600px) {
    header.top .wrap { height:auto; padding:10px 16px; gap:8px; flex-wrap:wrap; }
    header.top .brand-text small { display:none; }
    header.top nav.nav { order:3; width:100%; flex-wrap:nowrap; overflow-x:auto; gap:2px; scrollbar-width:none; padding-bottom:1px; }
    header.top nav.nav::-webkit-scrollbar { display:none; }
    header.top nav.nav a { padding:6px 10px; font-size:13px; }
    header.top .user { padding:3px 6px 3px 10px; font-size:12px; }
    .container { margin:16px auto 0; padding:0 14px 56px; }
    .card { padding:16px 16px; border-radius:16px; }
    .hero { padding:28px 22px 26px; border-radius:20px; }
    .hero h1 { font-size:25px; letter-spacing:-.4px; }
    .hero p { font-size:13.5px; }
    .grid { grid-template-columns:1fr; }
    .split { grid-template-columns:1fr; }
    .form-grid { grid-template-columns:1fr; }
    .stats { grid-template-columns:repeat(2,1fr); gap:10px; }
    .stat .num { font-size:21px; }
    table { display:block; overflow-x:auto; white-space:nowrap; }
    th, td { white-space:normal; }
    .gallery .main { height:210px; }
    footer.foot .wrap { padding:22px 16px 28px; flex-direction:column; align-items:flex-start; gap:6px; }
  }
  @media (max-width: 420px) {
    .container { padding:0 12px; }
    .card { padding:14px 14px; }
    .hero { padding:24px 18px 22px; }
    .hero h1 { font-size:22px; }
    .product .actions { padding:10px 12px 14px; }
    .product .body { padding:12px 12px 4px; }
  }
`;

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

export function yuan(cents) {
  return (Number(cents || 0) / 100).toFixed(2);
}

export function maskStudentId(sid) {
  if (!sid) return '***';
  if (sid.length <= 4) return sid;
  return sid.slice(0, 2) + '****' + sid.slice(-2);
}

export const ORDER_STATUS_LABEL = {
  pending_payment: '待付款', paid: '已付款', pending_delivery: '待交付',
  completed: '已完成', after_sale: '售后中', cancelled: '已取消',
};

export const PRODUCT_STATUS_LABEL = {
  published: '在售', pending_review: '待审核', off_shelf: '已下架', rejected: '已驳回',
};

export const CONDITION_LABEL = { new: '全新', like_new: '几乎全新', good: '成色良好', fair: '有使用痕迹' };

/** 按分类给无图商品一个占位图标。 */
export function categoryEmoji(category) {
  const c = String(category || '');
  if (/数码|电子/.test(c)) return '📱';
  if (/图书|教材|书/.test(c)) return '📚';
  if (/出行|交通|自行车|滑板/.test(c)) return '🚲';
  if (/生活|日用|电器/.test(c)) return '💡';
  if (/运动|体育/.test(c)) return '🏀';
  if (/乐器|吉他|琴/.test(c)) return '🎸';
  if (/美妆|化妆|护肤|精华/.test(c)) return '💄';
  if (/家具|收纳|椅/.test(c)) return '🪑';
  if (/文具|资料|笔记/.test(c)) return '✏️';
  if (/票券|门票|票/.test(c)) return '🎫';
  if (/其他|绿植|盆栽/.test(c)) return '🌱';
  if (/服|衣/.test(c)) return '👕';
  return '🎒';
}

/** 分类 -> 封面基调（用于无图商品的渐变卡片）。 */
export function categoryTone(category) {
  const c = String(category || '');
  if (/数码|电子/.test(c)) return 'blue';
  if (/图书|教材|书/.test(c)) return 'emerald';
  if (/出行|交通|自行车|滑板/.test(c)) return 'amber';
  if (/生活|日用|电器/.test(c)) return 'violet';
  if (/运动|体育/.test(c)) return 'rose';
  if (/服饰|衣/.test(c)) return 'pink';
  if (/乐器|吉他|琴/.test(c)) return 'indigo';
  if (/美妆|化妆|护肤/.test(c)) return 'fuchsia';
  if (/家具|收纳|椅/.test(c)) return 'teal';
  if (/文具|资料|笔记/.test(c)) return 'sky';
  if (/票券|票/.test(c)) return 'orange';
  return 'slate';
}

export function stars(rating) {
  const n = Math.max(0, Math.min(5, Math.round(Number(rating) || 0)));
  return '★'.repeat(n) + '☆'.repeat(5 - n);
}

export function layout(title, content, account) {
  const adminLink = account && account.role === 'admin' ? '<a href="/admin">运营后台</a>' : '';
  const userHtml = account
    ? `<span class="user">你好，${escapeHtml(account.name)}（${escapeHtml(maskStudentId(account.student_id))}）<a href="/profile">个人中心</a><a href="/logout">退出</a></span>`
    : `<span class="user"><a href="/profile">登录</a></span>`;
  const activeByTitle = {
    '商品列表': '/products', '购物车': '/cart', '我的订单': '/orders', '卖家中心': '/seller',
    '站内消息': '/messages', '运营后台': '/admin', '我的投诉': '/complaints',
  };
  const active = activeByTitle[title] || '';
  const navLink = (href, label) => `<a href="${href}"${active === href ? ' class="active"' : ''}>${label}</a>`;
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#4f46e5">
<title>${escapeHtml(title)} - 校园二手交易平台</title>
<style>${BASE_CSS}</style>
</head>
<body>
<header class="top"><div class="wrap">
  <a class="brand" href="/"><span class="logo-mark">集</span><span class="brand-text">校园二手<small>CAMPUS MARKET</small></span></a>
  <nav class="nav">
    ${navLink('/products', '商品列表')}
    ${navLink('/cart', '购物车')}
    ${navLink('/orders', '我的订单')}
    ${navLink('/seller', '卖家中心')}
    ${navLink('/messages', '消息')}
    ${account && account.role === 'admin' ? `<a href="/admin"${active === '/admin' ? ' class="active"' : ''}>运营后台</a>` : ''}
  </nav>
  ${userHtml}
</div></header>
<div class="container">${content}</div>
<footer class="foot"><div class="wrap">
  <span>© ${new Date().getFullYear()} 校园二手 · Campus Market</span>
  <span><a href="/products">商品列表</a> · <a href="/seller">发布闲置</a></span>
</div></footer>
</body>
</html>`;
}
