// src/web/pages.mjs — 页面渲染函数（v2：买家 / 卖家 / 运营管理员三端 + 支付沙箱 + 评价 + 投诉 + 站内消息）
// 所有数据来自真实 SQLite；页面由实际 HTTP 服务渲染。
import {
  escapeHtml, yuan, maskStudentId, ORDER_STATUS_LABEL, PRODUCT_STATUS_LABEL,
  CONDITION_LABEL, categoryEmoji, categoryTone, stars, layout,
} from './layout.mjs';

function coverHtml(db, product) {
  const img = db.prepare('SELECT id FROM product_images WHERE product_id = ? ORDER BY id LIMIT 1').get(product.id);
  if (img) return `<div class="cover"><img src="/images/${img.id}" alt="${escapeHtml(product.title)}"></div>`;
  return `<div class="cover tone-${categoryTone(product.category)}"><span class="emoji">${categoryEmoji(product.category)}</span></div>`;
}

function price(cents) { return `¥${yuan(cents)}`; }

function dateStr(ms) {
  const d = new Date(Number(ms) || Date.now());
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function isParticipant(db, orderId, account) {
  if (!account) return false;
  const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
  if (!o) return false;
  if (o.buyer_id === account.account_id) return true;
  return Boolean(db.prepare(`SELECT 1 AS x FROM order_items oi JOIN products p ON p.id = oi.product_id
    WHERE oi.order_id = ? AND p.seller_id = ? LIMIT 1`).get(orderId, account.account_id));
}

// ---------------------------------------------------------------------------
// 首页
// ---------------------------------------------------------------------------
export function pageHome(db, account = null) {
  const published = db.prepare("SELECT COUNT(*) AS c FROM products WHERE status = 'published'").get().c;
  const users = db.prepare('SELECT COUNT(*) AS c FROM accounts').get().c;
  const ordersDone = db.prepare("SELECT COUNT(*) AS c FROM orders WHERE status IN ('paid','pending_delivery','completed')").get().c;
  const gmv = db.prepare("SELECT COALESCE(SUM(total_cents),0) AS s FROM orders WHERE status IN ('paid','pending_delivery','completed')").get().s;
  const latest = db.prepare(`SELECT p.*, a.name AS seller FROM products p LEFT JOIN accounts a ON a.id = p.seller_id
    WHERE p.status = 'published' ORDER BY p.created_at DESC, p.price_cents ASC LIMIT 8`).all();
  const cats = db.prepare("SELECT DISTINCT category FROM products WHERE status = 'published' AND category != '' ORDER BY category").all().map(r => r.category);
  const cards = latest.map(p => `
    <div class="product" data-product-id="${p.id}">
      ${coverHtml(db, p)}
      <div class="body">
        <h3><a href="/products/${p.id}">${escapeHtml(p.title)}</a></h3>
        <div class="price">${price(p.price_cents)}</div>
        <div class="meta">${escapeHtml(p.campus)} · ${escapeHtml(p.department || '未注明院系')} · ${escapeHtml(p.category || '未分类')}</div>
      </div>
      <div class="actions"><a class="btn small ghost" href="/products/${p.id}">查看详情</a></div>
    </div>`).join('');
  const catLinks = cats.map(c => `<a class="btn small ghost" href="/products?category=${encodeURIComponent(c)}">${escapeHtml(c)}</a>`).join(' ');
  const content = `
    <div class="hero">
      <span class="hero-tag">校园闲置 · 当面自提</span>
      <h1>欢迎来到<span class="grad">校园二手交易平台</span></h1>
      <p>校内闲置，随手可淘。发布闲置或挑一件好物，当面自提更放心。</p>
      <div class="cta">
        <a class="btn" href="/products">去逛逛</a>
        <a class="btn ghost" href="/seller">发布闲置</a>
        ${account && account.role === 'admin' ? '<a class="btn ghost" href="/admin">运营后台</a>' : ''}
      </div>
    </div>
    <div class="stats">
      <div class="stat"><div class="num">${published}</div><div class="lbl">在售商品</div></div>
      <div class="stat"><div class="num">${users}</div><div class="lbl">注册用户</div></div>
      <div class="stat"><div class="num">${ordersDone}</div><div class="lbl">成交订单</div></div>
      <div class="stat"><div class="num">${price(gmv)}</div><div class="lbl">累计成交额</div></div>
    </div>
    <div class="card">
      <div class="row between"><div class="section-title">最新上架</div><div class="row">${catLinks}</div></div>
      ${latest.length === 0 ? '<p class="muted">暂无在售商品。</p>' : `<div class="grid">${cards}</div>`}
    </div>`;
  return layout('首页', content, account);
}

// ---------------------------------------------------------------------------
// 商品列表 / 搜索
// ---------------------------------------------------------------------------
export function pageProducts(db, query, account = null) {
  const keyword = (query.get('keyword') || '').trim();
  const department = (query.get('department') || '').trim();
  const category = (query.get('category') || '').trim();
  const minPrice = query.get('minPrice') || '';
  const maxPrice = query.get('maxPrice') || '';
  const sort = (query.get('sort') || '').trim();

  const conditions = ["p.status = 'published'"];
  const args = [];
  if (keyword) { conditions.push('(p.title LIKE ? OR p.description LIKE ?)'); args.push(`%${keyword}%`, `%${keyword}%`); }
  if (department) { conditions.push('p.department = ?'); args.push(department); }
  if (category) { conditions.push('p.category = ?'); args.push(category); }
  if (minPrice !== '') { conditions.push('p.price_cents >= ?'); args.push(Math.round(Number(minPrice) * 100)); }
  if (maxPrice !== '') { conditions.push('p.price_cents <= ?'); args.push(Math.round(Number(maxPrice) * 100)); }
  const orderBy = sort === 'price_asc' ? 'p.price_cents ASC, p.created_at DESC'
    : sort === 'price_desc' ? 'p.price_cents DESC, p.created_at DESC'
      : 'p.created_at DESC, p.price_cents ASC';

  const rows = db.prepare(`SELECT p.id, p.title, p.price_cents, p.campus, p.department, p.category, p.condition, p.stock, p.created_at, a.name AS seller
    FROM products p LEFT JOIN accounts a ON a.id = p.seller_id
    WHERE ${conditions.join(' AND ')} ORDER BY ${orderBy} LIMIT 100`).all(...args);
  const departments = db.prepare("SELECT DISTINCT department FROM products WHERE department IS NOT NULL AND department != '' ORDER BY department").all().map(r => r.department);
  const categories = db.prepare("SELECT DISTINCT category FROM products WHERE category IS NOT NULL AND category != '' ORDER BY category").all().map(r => r.category);
  const opt = (list, cur) => list.map(v => `<option value="${escapeHtml(v)}" ${v === cur ? 'selected' : ''}>${escapeHtml(v)}</option>`).join('');

  const productsHtml = rows.length === 0
    ? '<div class="empty-state"><div class="empty-ico">🔍</div><div>没有找到相关商品，换个关键词试试</div></div>'
    : `<div class="grid">${rows.map(p => `
      <div class="product" data-product-id="${p.id}">
        ${coverHtml(db, p)}
        <div class="body">
          <h3><a href="/products/${p.id}">${escapeHtml(p.title)}</a></h3>
          <div class="price">${price(p.price_cents)}</div>
          <div class="meta">${escapeHtml(p.campus)} · ${escapeHtml(p.department || '未注明院系')} · ${escapeHtml(p.category || '未分类')}</div>
          <div class="meta">成色：${escapeHtml(CONDITION_LABEL[p.condition] || p.condition)} · 卖家：${escapeHtml(p.seller || '未知')}${p.stock != null ? ` · 库存 ${p.stock}` : ''}</div>
        </div>
        <div class="actions">
          <a class="btn small ghost" href="/products/${p.id}">查看详情</a>
          <form method="POST" action="/cart/add" class="add-form" style="margin:0">
            <input type="hidden" name="product_id" value="${p.id}">
            <input type="hidden" name="quantity" value="1">
            <button class="btn small" type="submit" data-action="add-to-cart" data-product-id="${p.id}" aria-label="把 ${escapeHtml(p.title)} 加入购物车">加入购物车</button>
          </form>
        </div>
      </div>`).join('')}</div>`;

  const content = `
    <div class="card">
      <form class="search" method="GET" action="/products">
        <input type="text" name="keyword" value="${escapeHtml(keyword)}" placeholder="搜索你想要的闲置…" aria-label="关键词搜索">
        <select name="department" aria-label="按院系筛选"><option value="">全部院系</option>${opt(departments, department)}</select>
        <select name="category" aria-label="按分类筛选"><option value="">全部分类</option>${opt(categories, category)}</select>
        <input type="number" name="minPrice" value="${escapeHtml(minPrice)}" placeholder="最低价(元)" step="0.01" min="0">
        <input type="number" name="maxPrice" value="${escapeHtml(maxPrice)}" placeholder="最高价(元)" step="0.01" min="0">
        <select name="sort" aria-label="排序">
          <option value="">最新发布</option>
          <option value="price_asc" ${sort === 'price_asc' ? 'selected' : ''}>价格从低到高</option>
          <option value="price_desc" ${sort === 'price_desc' ? 'selected' : ''}>价格从高到低</option>
        </select>
        <button type="submit">搜索</button>
      </form>
    </div>
    <div class="quick-cats" aria-label="按分类浏览">
      <a class="chip-link${category === '' ? ' active' : ''}" href="/products">全部分类</a>
      ${categories.map(c => `<a class="chip-link${category === c ? ' active' : ''}" href="/products?category=${encodeURIComponent(c)}">${categoryEmoji(c)} ${escapeHtml(c)}</a>`).join('')}
    </div>
    <div class="row between" style="margin-bottom:10px">
      <div class="muted">共 ${rows.length} 件商品${keyword ? `（关键词：${escapeHtml(keyword)}）` : ''}</div>
      <a class="btn small" href="/seller">发布闲置</a>
    </div>
    ${productsHtml}`;
  return layout('商品列表', content, account);
}

// ---------------------------------------------------------------------------
// 商品详情
// ---------------------------------------------------------------------------
export function pageProductDetail(db, id, account) {
  const p = db.prepare(`SELECT p.*, a.name AS seller, a.credit_score AS seller_credit, a.id AS seller_account
    FROM products p LEFT JOIN accounts a ON a.id = p.seller_id WHERE p.id = ?`).get(id);
  if (!p) return layout('商品详情', '<div class="card">商品不存在或已下架。</div>', account);

  const images = db.prepare('SELECT id FROM product_images WHERE product_id = ? ORDER BY id').all(id);
  const gallery = images.length > 0
    ? `<div class="gallery"><img class="main" src="/images/${images[0].id}" alt="${escapeHtml(p.title)}">${images.slice(1).map(i => `<img src="/images/${i.id}" alt="商品图片">`).join('')}</div>`
    : `<div class="gallery"><div class="cover main" style="width:100%;max-width:420px;height:240px;border-radius:10px;font-size:64px">${categoryEmoji(p.category)}</div></div>`;

  const reviews = db.prepare(`SELECT r.*, a.name AS reviewer FROM reviews r LEFT JOIN accounts a ON a.id = r.reviewer_id
    WHERE r.product_id = ? ORDER BY r.created_at DESC LIMIT 20`).all(id);
  const avg = reviews.length > 0 ? (reviews.reduce((s, r) => s + r.rating, 0) / reviews.length) : 0;
  const reviewsHtml = reviews.length === 0
    ? '<p class="muted">暂无评价。</p>'
    : `<div class="muted" style="margin-bottom:6px">平均 <span class="stars">${stars(avg)}</span> ${avg.toFixed(1)} 分 · ${reviews.length} 条评价</div>` +
      reviews.map(r => `<div class="card" style="padding:10px 12px;margin-bottom:8px"><span class="stars">${stars(r.rating)}</span> <strong>${escapeHtml(r.reviewer || '同学')}</strong> <span class="muted">${dateStr(r.created_at)}</span><div>${escapeHtml(r.body || '（未填写文字评价）')}</div></div>`).join('');

  const complaintForm = account
    ? `<details style="margin-top:8px"><summary class="muted">举报该商品 / 卖家</summary>
        <form method="POST" action="/complaints" style="margin-top:8px">
          <input type="hidden" name="product_id" value="${p.id}">
          <textarea name="reason" required placeholder="请描述违规或纠纷情况（如：虚假描述、违禁品、收款不发货）"></textarea>
          <button class="btn small warn" type="submit">提交投诉</button>
        </form></details>`
    : '<p class="muted">登录后可举报该商品。</p>';

  const statusBadge = p.status !== 'published'
    ? `<div class="alert err">该商品当前状态：${escapeHtml(PRODUCT_STATUS_LABEL[p.status] || p.status)}${p.status_reason ? `（${escapeHtml(p.status_reason)}）` : ''}，暂不可购买。</div>`
    : '';

  const content = `
    ${statusBadge}
    <div class="split">
      <div class="card">
        <h1 style="margin:0 0 10px;font-size:22px">${escapeHtml(p.title)}</h1>
        ${gallery}
        <div class="price" style="color:#dc2626;font-weight:800;font-size:26px">${price(p.price_cents)}</div>
        <p>${escapeHtml(p.description || '卖家未填写描述')}</p>
        <table>
          <tr><th>校区</th><td>${escapeHtml(p.campus)}</td></tr>
          <tr><th>院系</th><td>${escapeHtml(p.department || '未注明')}</td></tr>
          <tr><th>分类</th><td>${escapeHtml(p.category || '未分类')}</td></tr>
          <tr><th>成色</th><td>${escapeHtml(CONDITION_LABEL[p.condition] || p.condition)}</td></tr>
          <tr><th>库存</th><td>${p.stock != null ? p.stock : '—'}</td></tr>
          <tr><th>卖家</th><td>${escapeHtml(p.seller || '未知')}（信用分 ${p.seller_credit != null ? p.seller_credit : '—'}）</td></tr>
        </table>
        ${p.status === 'published' ? `
        <form method="POST" action="/cart/add" style="margin-top:16px">
          <input type="hidden" name="product_id" value="${p.id}">
          <label>数量 <input type="number" name="quantity" value="1" min="1" max="${p.stock != null ? p.stock : 99}"></label>
          <button class="btn" type="submit" data-action="add-to-cart" data-product-id="${p.id}">加入购物车</button>
        </form>` : ''}
        <p style="margin-top:8px"><a href="/products">← 返回商品列表</a></p>
        ${complaintForm}
      </div>
      <div class="card">
        <div class="section-title">商品评价</div>
        ${reviewsHtml}
      </div>
    </div>`;
  return layout('商品详情', content, account);
}

// ---------------------------------------------------------------------------
// 购物车
// ---------------------------------------------------------------------------
export function pageCart(db, account) {
  if (!account) return layout('购物车', '<div class="alert err">请先登录后查看购物车。 <a href="/profile">前往登录</a></div>', null);
  const rows = db.prepare(`SELECT c.id, c.quantity, p.id AS product_id, p.title, p.price_cents, p.status, p.stock
    FROM cart_items c JOIN products p ON p.id = c.product_id WHERE c.account_id = ? ORDER BY c.created_at DESC`).all(account.account_id);
  let total = 0;
  const itemsHtml = rows.length === 0
    ? '<p>购物车是空的，<a href="/products">去挑选商品</a>。</p>'
    : `<table><tr><th>商品</th><th>单价</th><th>数量</th><th>小计</th><th>操作</th></tr>${rows.map(r => {
      const subtotal = r.price_cents * r.quantity;
      total += subtotal;
      const warn = r.status !== 'published' ? ' <span class="status st-off_shelf">已下架</span>' : '';
      return `<tr>
        <td><a href="/products/${r.product_id}">${escapeHtml(r.title)}</a>${warn}</td>
        <td>${price(r.price_cents)}</td>
        <td>${r.quantity}</td>
        <td>${price(subtotal)}</td>
        <td><form method="POST" action="/cart/remove" style="margin:0"><input type="hidden" name="product_id" value="${r.product_id}"><button class="btn small ghost" type="submit">移除</button></form></td>
      </tr>`;
    }).join('')}</table>`;

  const content = `
    <div class="card"><h1 style="margin:0 0 10px;font-size:20px">购物车</h1>${itemsHtml}
    ${rows.length > 0 ? `<div style="margin-top:16px" class="row between"><strong>合计：${price(total)}</strong>
      <form method="POST" action="/orders/place" style="margin:0"><button class="btn" type="submit">提交订单</button></form></div>` : ''}
    </div>`;
  return layout('购物车', content, account);
}

// ---------------------------------------------------------------------------
// 我的订单
// ---------------------------------------------------------------------------
export function pageOrders(db, account) {
  if (!account) return layout('我的订单', '<div class="alert err">请先登录后查看订单。 <a href="/profile">前往登录</a></div>', null);
  const orders = db.prepare('SELECT * FROM orders WHERE buyer_id = ? ORDER BY created_at DESC').all(account.account_id);
  const ordersHtml = orders.length === 0
    ? '<div class="card"><div class="empty-state"><div class="empty-ico">🧾</div><div>还没有订单</div><a class="btn small ghost" href="/products">去逛逛</a></div></div>'
    : orders.map(o => {
      const items = db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(o.id);
      const review = db.prepare('SELECT * FROM reviews WHERE order_id = ? AND reviewer_id = ?').get(o.id, account.account_id);
      const btn = (action, label, cls = '') => `<form method="POST" action="/orders/${o.id}/${action}" style="margin:0"><button class="btn small ${cls}" type="submit">${label}</button></form>`;
      let actions = '';
      if (o.status === 'pending_payment') {
        actions = `<a class="btn small" href="/pay/${o.id}">去支付（沙箱）</a> ${btn('cancel', '取消订单', 'gray')}`;
      } else if (o.status === 'paid') {
        actions = `<span class="muted">已付款，等待卖家发货</span> ${btn('after-sale', '申请售后', 'warn')}`;
      } else if (o.status === 'pending_delivery') {
        actions = `<span class="muted">卖家已发货，请校内自提交接后确认</span> ${btn('confirm', '确认收货')} ${btn('after-sale', '申请售后', 'warn')}`;
      } else if (o.status === 'completed') {
        actions = review ? `<span class="stars">${stars(review.rating)}</span> <span class="muted">已评价</span>` : `<span class="muted">交易完成</span> ${btn('after-sale', '申请售后', 'warn')}`;
      } else if (o.status === 'after_sale') {
        actions = '<span class="muted">售后处理中，等待运营介入</span>';
      } else if (o.status === 'cancelled') {
        actions = '<span class="muted">订单已取消</span>';
      }
      const reviewForm = o.status === 'completed' && !review
        ? `<form method="POST" action="/orders/${o.id}/review" style="margin-top:10px">
            <div class="row"><strong>评价本单</strong>
              <select name="rating" style="width:auto;margin:0"><option value="5">★★★★★ 5 分</option><option value="4">★★★★☆ 4 分</option><option value="3">★★★☆☆ 3 分</option><option value="2">★★☆☆☆ 2 分</option><option value="1">★☆☆☆☆ 1 分</option></select>
            </div>
            <textarea name="body" placeholder="说说这次交易的体验（商品成色、沟通、交付）" style="margin-top:8px"></textarea>
            <button class="btn small" type="submit">提交评价</button>
          </form>`
        : review ? `<div class="muted" style="margin-top:8px">我的评价：<span class="stars">${stars(review.rating)}</span> ${escapeHtml(review.body || '')}</div>` : '';
      return `<div class="card">
          <div class="row between"><div><strong>订单号：${escapeHtml(o.order_no)}</strong> <span class="status st-${escapeHtml(o.status)}">${ORDER_STATUS_LABEL[o.status] || o.status}</span></div>
          <div class="muted">${dateStr(o.created_at)}</div></div>
          <div style="margin-top:8px;color:var(--muted)">总额：${price(o.total_cents)}</div>
          <table style="margin-top:8px"><tr><th>商品</th><th>单价</th><th>数量</th></tr>
          ${items.map(i => `<tr><td><a href="/products/${i.product_id}">${escapeHtml(i.title)}</a></td><td>${price(i.price_cents)}</td><td>${i.quantity}</td></tr>`).join('')}
          </table>
          <div class="row" style="margin-top:10px">${actions}<a class="btn small ghost" href="/messages?order=${o.id}">联系卖家</a></div>
          ${reviewForm}
        </div>`;
    }).join('');
  const content = `<div class="card"><h1 style="margin:0;font-size:20px">我的订单</h1></div>${ordersHtml}`;
  return layout('我的订单', content, account);
}

// ---------------------------------------------------------------------------
// 沙箱支付页
// ---------------------------------------------------------------------------
export function pagePay(db, order, account) {
  const items = db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(order.id);
  const paid = db.prepare('SELECT * FROM payments WHERE order_id = ?').get(order.id);
  const body = paid
    ? `<div class="alert ok">支付成功（沙箱流水 ${escapeHtml(paid.idem_key)}）。</div><a class="btn" href="/orders">返回我的订单</a>`
    : order.status !== 'pending_payment'
      ? `<div class="alert info">订单当前状态：${ORDER_STATUS_LABEL[order.status] || order.status}。</div><a class="btn" href="/orders">返回我的订单</a>`
      : `<form method="POST" action="/pay/${order.id}"><button class="btn" type="submit">确认支付 ${price(order.total_cents)}（沙箱）</button></form>
         <p class="muted" style="margin-top:10px">沙箱支付，不产生真实扣款。</p>`;
  const content = `
    <div class="card">
      <h1 style="margin:0 0 8px;font-size:20px">收银台（沙箱支付）</h1>
      <p class="muted">订单号 ${escapeHtml(order.order_no)} · 状态 <span class="status st-${escapeHtml(order.status)}">${ORDER_STATUS_LABEL[order.status] || order.status}</span></p>
      <table><tr><th>商品</th><th>单价</th><th>数量</th></tr>${items.map(i => `<tr><td>${escapeHtml(i.title)}</td><td>${price(i.price_cents)}</td><td>${i.quantity}</td></tr>`).join('')}</table>
      <p style="font-size:18px;font-weight:700;margin:12px 0">应付：${price(order.total_cents)}</p>
      ${body}
    </div>`;
  return layout('收银台', content, account);
}

// ---------------------------------------------------------------------------
// 卖家中心
// ---------------------------------------------------------------------------
export function pageSeller(db, account, msg = '', isErr = false) {
  if (!account) return layout('卖家中心', '<div class="alert err">请先登录后进入卖家中心。 <a href="/profile">前往登录</a></div>', null);
  const mine = db.prepare('SELECT * FROM products WHERE seller_id = ? ORDER BY created_at DESC').all(account.account_id);
  const publishedCount = mine.filter(p => p.status === 'published').length;
  const pendingCount = mine.filter(p => p.status === 'pending_review').length;
  const toShip = db.prepare(`SELECT DISTINCT o.* FROM orders o JOIN order_items oi ON oi.order_id = o.id JOIN products p ON p.id = oi.product_id
    WHERE p.seller_id = ? AND o.status = 'paid' ORDER BY o.created_at DESC`).all(account.account_id);
  const sold = db.prepare(`SELECT COALESCE(SUM(oi.price_cents * oi.quantity),0) AS s FROM orders o JOIN order_items oi ON oi.order_id = o.id
    JOIN products p ON p.id = oi.product_id WHERE p.seller_id = ? AND o.status IN ('paid','pending_delivery','completed')`).get(account.account_id).s;

  const rows = mine.length === 0
    ? '<tr><td colspan="6" class="muted">还没有发布过商品。</td></tr>'
    : mine.map(p => {
      const status = `<span class="status st-${escapeHtml(p.status)}">${PRODUCT_STATUS_LABEL[p.status] || p.status}</span>${p.status_reason ? ` <span class="muted">${escapeHtml(p.status_reason)}</span>` : ''}`;
      const act = p.status === 'published'
        ? `<form method="POST" action="/seller/products/${p.id}/status" style="margin:0"><input type="hidden" name="action" value="off"><button class="btn small gray" type="submit">下架</button></form>`
        : p.status === 'off_shelf'
          ? `<form method="POST" action="/seller/products/${p.id}/status" style="margin:0"><input type="hidden" name="action" value="on"><button class="btn small ghost" type="submit">重新上架</button></form>`
          : '<span class="muted">—</span>';
      return `<tr><td>${p.id}</td><td><a href="/products/${p.id}">${escapeHtml(p.title)}</a></td><td>${price(p.price_cents)}</td><td>${p.stock}</td><td>${status}</td><td>${act}</td></tr>`;
    }).join('');
  const shipHtml = toShip.length === 0
    ? '<p class="muted">暂无待发货订单。</p>'
    : toShip.map(o => {
      const items = db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(o.id);
      return `<div class="card" style="padding:10px 12px;margin-bottom:8px"><div class="row between"><strong>${escapeHtml(o.order_no)}</strong>
        <form method="POST" action="/seller/orders/${o.id}/ship" style="margin:0"><button class="btn small" type="submit">发货</button></form></div>
        <div class="muted">${items.map(i => `${escapeHtml(i.title)} × ${i.quantity}`).join('、')} · 总额 ${price(o.total_cents)}</div></div>`;
    }).join('');

  const content = `
    ${msg ? `<div class="alert ${isErr ? 'err' : 'ok'}">${escapeHtml(msg)}</div>` : ''}
    <div class="stats">
      <div class="stat"><div class="num">${publishedCount}</div><div class="lbl">在售商品</div></div>
      <div class="stat"><div class="num">${pendingCount}</div><div class="lbl">待审核</div></div>
      <div class="stat"><div class="num">${toShip.length}</div><div class="lbl">待发货订单</div></div>
      <div class="stat"><div class="num">${price(sold)}</div><div class="lbl">累计成交额</div></div>
    </div>
    <div class="split">
      <div class="card">
        <h2>发布闲置商品</h2>
        <form method="POST" action="/seller/publish" enctype="application/x-www-form-urlencoded" id="publishForm">
          <label>标题 <input type="text" name="title" required maxlength="80" placeholder="例如：九成新机械键盘"></label>
          <label>描述 <textarea name="description" placeholder="成色、入手时间、交易方式等"></textarea></label>
          <div class="form-grid">
            <label>成色 <select name="condition">
              ${Object.entries(CONDITION_LABEL).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}
            </select></label>
            <label>价格（元） <input type="number" name="price" required min="0.01" step="0.01" placeholder="例如 99.00"></label>
            <label>校区 <input type="text" name="campus" required list="campusOptions" placeholder="主校区 / 东校区 / 西校区"></label>
            <label>院系 <input type="text" name="department" list="deptOptions" placeholder="如：计算机学院"></label>
            <label>分类 <input type="text" name="category" list="catOptions" placeholder="如：数码 / 图书 / 出行"></label>
            <label>库存 <input type="number" name="stock" value="1" min="1" max="999"></label>
          </div>
          <datalist id="campusOptions"><option value="主校区"></option><option value="东校区"></option><option value="西校区"></option><option value="南校区"></option><option value="北校区"></option></datalist>
          <datalist id="catOptions"><option value="数码"></option><option value="图书"></option><option value="出行"></option><option value="生活"></option><option value="运动"></option><option value="服饰"></option><option value="乐器"></option><option value="美妆"></option><option value="家具"></option><option value="文具"></option><option value="票券"></option><option value="其他"></option></datalist>
          <datalist id="deptOptions"><option value="计算机学院"></option><option value="软件学院"></option><option value="数学学院"></option><option value="物理学院"></option><option value="化学化工学院"></option><option value="生命科学学院"></option><option value="机械工程学院"></option><option value="电子信息工程学院"></option><option value="经济管理学院"></option><option value="外国语学院"></option><option value="文学与传媒学院"></option><option value="法学院"></option><option value="艺术学院"></option><option value="体育学院"></option><option value="教育学院"></option><option value="土木工程学院"></option><option value="环境科学与工程学院"></option><option value="医学院"></option><option value="马克思主义学院"></option><option value="国际教育学院"></option></datalist>
          <label>商品图片（最多 3 张）
            <input type="file" name="imageFiles" id="imageFiles" accept="image/*" multiple>
          </label>
          <input type="hidden" name="images" id="imagesPayload" value="">
          <div class="thumbs" id="thumbs"></div>
          <button class="btn" type="submit">提交发布</button>
        </form>
      </div>
      <div class="card">
        <h2>待发货订单</h2>
        ${shipHtml}
      </div>
    </div>
    <div class="card">
      <h2>我的商品</h2>
      <table><tr><th>ID</th><th>标题</th><th>价格</th><th>库存</th><th>状态</th><th>操作</th></tr>${rows}</table>
    </div>
    <script>
    (function () {
      var input = document.getElementById('imageFiles');
      var hidden = document.getElementById('imagesPayload');
      var thumbs = document.getElementById('thumbs');
      if (!input) return;
      input.addEventListener('change', function () {
        var files = Array.prototype.slice.call(input.files || []).slice(0, 3);
        var urls = [];
        var pending = files.length;
        if (pending === 0) { hidden.value = ''; thumbs.innerHTML = ''; return; }
        files.forEach(function (file) {
          var reader = new FileReader();
          reader.onload = function () {
            var img = new Image();
            img.onload = function () {
              var maxW = 720, scale = Math.min(1, maxW / (img.width || 1));
              var canvas = document.createElement('canvas');
              canvas.width = Math.max(1, Math.round((img.width || 1) * scale));
              canvas.height = Math.max(1, Math.round((img.height || 1) * scale));
              canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
              urls.push(canvas.toDataURL('image/jpeg', 0.72));
              pending -= 1;
              if (pending === 0) {
                hidden.value = JSON.stringify(urls);
                thumbs.innerHTML = urls.map(function (u) { return '<img src="' + u + '" alt="预览">'; }).join('');
              }
            };
            img.onerror = function () { pending -= 1; if (pending === 0) { hidden.value = JSON.stringify(urls); thumbs.innerHTML = ''; } };
            img.src = reader.result;
          };
          reader.readAsDataURL(file);
        });
      });
    })();
    </script>`;
  return layout('卖家中心', content, account);
}

// ---------------------------------------------------------------------------
// 运营后台
// ---------------------------------------------------------------------------
export function pageAdmin(db, account, msg = '', isErr = false) {
  if (!account || account.role !== 'admin') {
    return layout('运营后台', '<div class="card"><h2>403 · 需要运营管理员权限</h2><p class="muted">使用学号 <code>admin</code> 登录后可访问；本次越权访问已记入审计日志。</p></div>', account);
  }
  const gmv = db.prepare("SELECT COALESCE(SUM(total_cents),0) AS s FROM orders WHERE status IN ('paid','pending_delivery','completed')").get().s;
  const orderCount = db.prepare('SELECT COUNT(*) AS c FROM orders').get().c;
  const users = db.prepare('SELECT COUNT(*) AS c FROM accounts').get().c;
  const onSale = db.prepare("SELECT COUNT(*) AS c FROM products WHERE status='published'").get().c;
  const pending = db.prepare("SELECT p.*, a.name AS seller FROM products p LEFT JOIN accounts a ON a.id = p.seller_id WHERE p.status = 'pending_review' ORDER BY p.created_at").all();
  const published = db.prepare("SELECT p.*, a.name AS seller FROM products p LEFT JOIN accounts a ON a.id = p.seller_id WHERE p.status = 'published' ORDER BY p.created_at DESC LIMIT 12").all();
  const complaints = db.prepare("SELECT c.*, p.title AS product_title, a.name AS reporter FROM complaints c LEFT JOIN products p ON p.id = c.product_id LEFT JOIN accounts a ON a.id = c.reporter_id ORDER BY (c.status = 'open') DESC, c.created_at DESC LIMIT 12").all();
  const afterSales = db.prepare("SELECT o.*, a.name AS buyer FROM orders o LEFT JOIN accounts a ON a.id = o.buyer_id WHERE o.status = 'after_sale' ORDER BY o.updated_at DESC").all();
  const audits = db.prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT 20').all();

  // 近 7 天成交趋势（按本地日期聚合）
  const days = [];
  for (let i = 6; i >= 0; i -= 1) {
    const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - i);
    days.push({ start: d.getTime(), end: d.getTime() + 86400000, label: `${d.getMonth() + 1}/${d.getDate()}` });
  }
  const series = days.map(day => {
    const row = db.prepare("SELECT COUNT(*) AS c, COALESCE(SUM(total_cents),0) AS s FROM orders WHERE status IN ('paid','pending_delivery','completed') AND created_at >= ? AND created_at < ?").get(day.start, day.end);
    return { label: day.label, count: row.c, sum: row.s };
  });
  const maxSum = Math.max(1, ...series.map(s => s.sum));
  const bars = series.map(s => `<div class="col"><div class="muted" style="font-size:11px">${s.count ? '¥' + yuan(s.sum) : ''}</div>
      <div class="bar" style="height:${Math.max(3, Math.round((s.sum / maxSum) * 86))}%"></div><div class="lbl">${s.label}</div></div>`).join('');

  const pendingHtml = pending.length === 0 ? '<p class="muted">没有待审核商品。</p>' : pending.map(p => `
    <div class="card" style="padding:10px 12px;margin-bottom:8px">
      <div class="row between"><div><strong>${escapeHtml(p.title)}</strong> <span class="muted">${escapeHtml(p.seller || '')} · ${price(p.price_cents)} · 库存 ${p.stock}</span></div>
        <form method="POST" action="/admin/products/${p.id}/approve" style="margin:0"><button class="btn small" type="submit">通过</button></form></div>
      <div class="muted" style="margin:4px 0">${escapeHtml(p.description || '')}</div>
      <form method="POST" action="/admin/products/${p.id}/reject" class="row" style="margin:0">
        <input type="text" name="reason" placeholder="驳回原因" style="flex:1;margin:0">
        <button class="btn small danger" type="submit">驳回</button>
      </form>
    </div>`).join('');

  const publishedHtml = published.map(p => `
    <tr><td>${p.id}</td><td><a href="/products/${p.id}">${escapeHtml(p.title)}</a></td><td>${escapeHtml(p.seller || '')}</td><td>${price(p.price_cents)}</td>
      <td><form method="POST" action="/admin/products/${p.id}/off" class="row" style="margin:0">
        <input type="text" name="reason" placeholder="下架原因" style="width:120px;margin:0;padding:6px 8px">
        <button class="btn small danger" type="submit">下架</button></form></td></tr>`).join('');

  const complaintsHtml = complaints.length === 0 ? '<p class="muted">暂无投诉。</p>' : complaints.map(c => `
    <div class="card" style="padding:10px 12px;margin-bottom:8px">
      <div class="row between"><div><span class="status st-${escapeHtml(c.status)}">${c.status === 'open' ? '待处理' : '已处理'}</span>
        <strong>${escapeHtml(c.product_title || '商品 #' + c.product_id)}</strong> <span class="muted">举报人 ${escapeHtml(c.reporter || '')} · ${dateStr(c.created_at)}</span></div></div>
      <div style="margin:4px 0">${escapeHtml(c.reason)}</div>
      ${c.status === 'open' ? `<form method="POST" action="/admin/complaints/${c.id}/resolve" class="row" style="margin:0">
        <input type="text" name="resolution" placeholder="处理结果（如：已下架商品并警告卖家）" style="flex:1;margin:0">
        <button class="btn small" type="submit">处理完成</button></form>` : `<div class="muted">处理结果：${escapeHtml(c.resolution || '—')}</div>`}
    </div>`).join('');

  const afterSalesHtml = afterSales.length === 0 ? '<p class="muted">暂无售后订单。</p>' : afterSales.map(o => `
    <div class="row between" style="padding:6px 0;border-bottom:1px dashed var(--line)">
      <span><strong>${escapeHtml(o.order_no)}</strong> · 买家 ${escapeHtml(o.buyer || '')} · ${price(o.total_cents)}</span>
      <form method="POST" action="/admin/orders/${o.id}/after-sale-resolve" style="margin:0"><button class="btn small ghost" type="submit">售后处理完成</button></form>
    </div>`).join('');

  const auditHtml = audits.length === 0 ? '<p class="muted">暂无审计日志。</p>' : `<ul class="timeline">${audits.map(a => `<li><strong>${escapeHtml(a.action)}</strong> · ${escapeHtml(a.actor_name || 'system')} · <span class="muted">${dateStr(a.created_at)}</span>${a.target ? ` · ${escapeHtml(a.target)}` : ''}${a.detail ? ` — ${escapeHtml(a.detail)}` : ''}</li>`).join('')}</ul>`;

  const content = `
    ${msg ? `<div class="alert ${isErr ? 'err' : 'ok'}">${escapeHtml(msg)}</div>` : ''}
    <div class="stats">
      <div class="stat"><div class="num">${price(gmv)}</div><div class="lbl">成交额 GMV</div></div>
      <div class="stat"><div class="num">${orderCount}</div><div class="lbl">订单总数</div></div>
      <div class="stat"><div class="num">${users}</div><div class="lbl">注册用户</div></div>
      <div class="stat"><div class="num">${onSale}</div><div class="lbl">在售商品</div></div>
      <div class="stat"><div class="num">${pending.length}</div><div class="lbl">待审核商品</div></div>
      <div class="stat"><div class="num">${complaints.filter(c => c.status === 'open').length}</div><div class="lbl">待处理投诉</div></div>
    </div>
    <div class="split">
      <div class="card">
        <h2>近 7 天成交趋势</h2>
        <div class="bars">${bars}</div>
      </div>
      <div class="card">
        <h2>售后订单</h2>
        ${afterSalesHtml}
      </div>
    </div>
    <div class="card">
      <h2>待审核商品（${pending.length}）</h2>
      ${pendingHtml}
    </div>
    <div class="card">
      <h2>在售商品治理</h2>
      <table><tr><th>ID</th><th>标题</th><th>卖家</th><th>价格</th><th>下架</th></tr>${publishedHtml || '<tr><td colspan="5" class="muted">暂无</td></tr>'}</table>
    </div>
    <div class="card">
      <h2>投诉工单</h2>
      ${complaintsHtml}
    </div>
    <div class="card">
      <h2>审计日志</h2>
      ${auditHtml}
    </div>`;
  return layout('运营后台', content, account);
}

// ---------------------------------------------------------------------------
// 站内消息（按订单隔离）
// ---------------------------------------------------------------------------
export function pageMessages(db, account, orderId = null) {
  if (!account) return layout('站内消息', '<div class="alert err">请先登录后查看消息。 <a href="/profile">前往登录</a></div>', null);
  const myOrders = db.prepare(`SELECT DISTINCT o.* FROM orders o LEFT JOIN order_items oi ON oi.order_id = o.id
    LEFT JOIN products p ON p.id = oi.product_id
    WHERE o.buyer_id = ? OR p.seller_id = ? ORDER BY o.created_at DESC LIMIT 30`).all(account.account_id, account.account_id);
  const list = myOrders.map(o => {
    const last = db.prepare('SELECT m.*, a.name AS sender FROM messages m LEFT JOIN accounts a ON a.id = m.sender_id WHERE m.order_id = ? ORDER BY m.id DESC LIMIT 1').get(o.id);
    const role = o.buyer_id === account.account_id ? '买家' : '卖家';
    return `<div class="row between" style="padding:8px 0;border-bottom:1px dashed var(--line)">
      <span><a href="/messages?order=${o.id}"><strong>${escapeHtml(o.order_no)}</strong></a> <span class="muted">${role} · ${ORDER_STATUS_LABEL[o.status] || o.status}</span>
      ${last ? `<div class="muted">${escapeHtml(last.sender || '')}：${escapeHtml(last.body.slice(0, 40))}</div>` : '<div class="muted">暂无消息</div>'}</span>
      <a class="btn small ghost" href="/messages?order=${o.id}">进入会话</a></div>`;
  }).join('') || '<div class="empty-state"><div class="empty-ico">💬</div><div>暂无会话</div></div>';

  let thread = '';
  const oid = Number(orderId);
  if (oid && isParticipant(db, oid, account)) {
    const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(oid);
    const msgs = db.prepare('SELECT m.*, a.name AS sender FROM messages m LEFT JOIN accounts a ON a.id = m.sender_id WHERE m.order_id = ? ORDER BY m.id').all(oid);
    thread = `<div class="card">
      <h2>订单 ${escapeHtml(o.order_no)} 的会话</h2>
      ${msgs.length === 0 ? '<p class="muted">还没有消息，发第一条吧。</p>' : msgs.map(m => `<div class="msg ${m.sender_id === account.account_id ? 'me' : 'other'}"><div class="who">${escapeHtml(m.sender || '')} · ${dateStr(m.created_at)}</div>${escapeHtml(m.body)}</div>`).join('')}
      <form method="POST" action="/messages" style="margin-top:10px">
        <input type="hidden" name="order_id" value="${oid}">
        <textarea name="body" required placeholder="输入消息…"></textarea>
        <button class="btn" type="submit">发送</button>
      </form>
    </div>`;
  } else if (oid) {
    thread = '<div class="alert err">无权查看该订单的会话（消息按订单隔离，跨订单不可见）。</div>';
  }
  const content = `${thread}<div class="card"><h2>我的会话</h2>${list}</div>`;
  return layout('站内消息', content, account);
}

// ---------------------------------------------------------------------------
// 我的投诉
// ---------------------------------------------------------------------------
export function pageComplaints(db, account) {
  if (!account) return layout('我的投诉', '<div class="alert err">请先登录后查看投诉。 <a href="/profile">前往登录</a></div>', null);
  const rows = db.prepare(`SELECT c.*, p.title AS product_title FROM complaints c LEFT JOIN products p ON p.id = c.product_id
    WHERE c.reporter_id = ? ORDER BY c.created_at DESC`).all(account.account_id);
  const html = rows.length === 0
    ? '<div class="empty-state"><div class="empty-ico">📭</div><div>暂无投诉记录</div></div>'
    : rows.map(c => `<div class="card" style="padding:10px 12px;margin-bottom:8px">
        <div class="row between"><strong>${escapeHtml(c.product_title || '商品 #' + c.product_id)}</strong><span class="status st-${escapeHtml(c.status)}">${c.status === 'open' ? '待处理' : '已处理'}</span></div>
        <div>${escapeHtml(c.reason)}</div>
        <div class="muted">${dateStr(c.created_at)}${c.resolution ? ` · 处理结果：${escapeHtml(c.resolution)}` : ''}</div></div>`).join('');
  return layout('我的投诉', `<div class="card"><h2>我的投诉</h2>${html}</div>`, account);
}

// ---------------------------------------------------------------------------
// 个人中心
// ---------------------------------------------------------------------------
export function pageProfile(db, account, msg = '', isErr = false) {
  let formHtml;
  if (account) {
    const myOrders = db.prepare('SELECT COUNT(*) AS c FROM orders WHERE buyer_id = ?').get(account.account_id).c;
    const myProducts = db.prepare('SELECT COUNT(*) AS c FROM products WHERE seller_id = ?').get(account.account_id).c;
    formHtml = `
      <div class="card">
        <h1 style="margin:0 0 8px;font-size:20px">个人中心</h1>
        ${msg ? `<div class="alert ${isErr ? 'err' : 'ok'}">${escapeHtml(msg)}</div>` : ''}
        <p>已登录：<strong>${escapeHtml(account.name)}</strong>（学号 ${escapeHtml(maskStudentId(account.student_id))}）</p>
        <p>角色：${account.role === 'admin' ? '运营管理员' : '学生'} · 信用分：<strong>${account.credit_score}</strong></p>
        <div class="stats">
          <div class="stat"><div class="num">${myOrders}</div><div class="lbl">我的订单</div></div>
          <div class="stat"><div class="num">${myProducts}</div><div class="lbl">我发布的商品</div></div>
          <div class="stat"><div class="num">${account.credit_score}</div><div class="lbl">信用分</div></div>
        </div>
        <div class="row">
          <a class="btn" href="/cart">查看购物车</a>
          <a class="btn ghost" href="/orders">查看订单</a>
          <a class="btn ghost" href="/seller">卖家中心</a>
          <a class="btn ghost" href="/messages">站内消息</a>
          <a class="btn ghost" href="/complaints">我的投诉</a>
          ${account.role === 'admin' ? '<a class="btn ghost" href="/admin">运营后台</a>' : ''}
        </div>
      </div>`;
  } else {
    formHtml = `
      <div class="card">
        <h1 style="margin:0 0 8px;font-size:20px">登录 / 注册</h1>
        ${msg ? `<div class="alert ${isErr ? 'err' : 'ok'}">${escapeHtml(msg)}</div>` : ''}
        <p class="muted">使用学号与姓名登录。</p>
        <form method="POST" action="/login">
          <label>学号 <input type="text" name="studentId" required placeholder="请输入学号"></label>
          <label>姓名 <input type="text" name="name" required placeholder="请输入姓名"></label>
          <button class="btn" type="submit">登录</button>
        </form>
        <p class="muted" style="margin-top:10px">演示：任意学号 + 姓名即可登录；<code>admin</code> 为运营管理员。</p>
      </div>`;
  }
  return layout('个人中心', formHtml, account);
}
