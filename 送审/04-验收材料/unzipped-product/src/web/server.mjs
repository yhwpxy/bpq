// src/web/server.mjs — 校园二手交易平台 Web 入口（v2：买家 / 卖家 / 运营管理员三端交易闭环）
// 路由：/、/products、/products/:id、/cart、/orders、/pay/:id、/profile、/seller、/admin、/messages、/complaints、/images/:id
// 健康检查：/healthz、/readyz；数据全部落 SQLite（node:sqlite，尊重 DB_PATH），启动幂等迁移 + 空库种子商品。
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { openWebDb, migrateWeb, audit, DEFAULT_DB_PATH } from './db.mjs';
import { layout, escapeHtml } from './layout.mjs';
import {
  pageHome, pageProducts, pageProductDetail, pageCart, pageOrders, pagePay,
  pageSeller, pageAdmin, pageMessages, pageComplaints, pageProfile,
} from './pages.mjs';

const HOST = process.env.HOST || '0.0.0.0';
const PORT = Number(process.env.PORT || 3000);
const DB_PATH = process.env.DB_PATH || DEFAULT_DB_PATH;
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 天
const BODY_LIMIT = 4 * 1024 * 1024; // 含 base64 图片

/**
 * 空库幂等预置种子商品：31 件已发布（status='published'、库存>0）+ 4 个种子卖家。
 * 覆盖 20 个院系 / 12 个分类 / 5 个校区 / 4 种成色，用于列表筛选、搜索、分页与运营治理演示。
 * [title, description, condition, priceCents, campus, department, category, stock, sellerIndex]
 */
const SEED_CATALOG = [
  ['二手 iPhone 13', '九成新，功能正常，附充电器', 'good', 260000, '主校区', '计算机学院', '数码', 3, 0],
  ['高等数学（同济版）', '几乎全新，无笔记', 'like_new', 1500, '东校区', '数学学院', '图书', 5, 0],
  ['捷安特自行车', '七成新，车况良好', 'fair', 45000, '主校区', '机械工程学院', '出行', 2, 0],
  ['宿舍台灯', 'LED 护眼台灯，九成新', 'good', 3500, '西校区', '电子信息工程学院', '生活', 8, 0],
  ['iPad Air 5 64G 平板（含笔）', '自用平板，电池健康度良好，附原装充电器与电容笔', 'like_new', 219900, '主校区', '软件学院', '数码', 1, 0],
  ['罗技 MX Keys 无线键盘', '办公码字神器，键帽无打油，附 Type-C 线', 'good', 32900, '主校区', '计算机学院', '数码', 2, 0],
  ['线性代数（第六版）教材', '同济版，重点已标注，适合期末复习', 'good', 1250, '东校区', '数学学院', '图书', 6, 0],
  ['计算机网络：自顶向下方法', '第八版，书角轻微磨损，内页干净', 'like_new', 4800, '主校区', '计算机学院', '图书', 3, 0],
  ['迪卡侬公路自行车 52 码', '骑行不到半年，变速顺畅，送车灯与锁', 'good', 68000, '南校区', '体育学院', '出行', 1, 1],
  ['电动滑板车（可折叠）', '续航约 20km，有使用痕迹，刹车灵敏', 'fair', 39900, '主校区', '机械工程学院', '出行', 1, 1],
  ['美的电热水壶 1.5L', '宿舍可用小功率款，九成新', 'good', 4500, '西校区', '化学化工学院', '生活', 4, 1],
  ['宿舍收纳架（三层）', '免安装可折叠，适合书桌旁收纳', 'good', 2800, '西校区', '土木工程学院', '家具', 3, 1],
  ['人体工学椅（网布）', '可调节腰托与扶手，毕业出，需自提', 'fair', 26800, '主校区', '经济管理学院', '家具', 1, 1],
  ['尤克里里 23 寸 单板', '音色清亮，附琴包与调音器', 'like_new', 15800, '东校区', '艺术学院', '乐器', 1, 1],
  ['雅马哈 F310 民谣吉他', '入门经典款，弦距舒适，送变调夹', 'good', 49900, '主校区', '文学与传媒学院', '乐器', 1, 1],
  ['羽毛球拍套装（两支）', '碳素拍杆，附球包与 3 只球', 'good', 8800, '南校区', '体育学院', '运动', 2, 2],
  ['瑜伽垫 加厚防滑 10mm', '全新未拆封，附收纳绑带', 'new', 3900, '东校区', '教育学院', '运动', 3, 2],
  ['优衣库摇粒绒外套 L 码', '黑色，穿过两次，已清洗', 'like_new', 7900, '东校区', '外国语学院', '服饰', 2, 2],
  ['学士服（含垂布）', '毕业拍照用，九成新，可整套出', 'good', 6000, '主校区', '法学院', '服饰', 4, 2],
  ['兰蔻小黑瓶精华 30ml', '全新未拆封，专柜礼盒装', 'new', 42000, '北校区', '医学院', '美妆', 1, 2],
  ['复古胶片相机 旁轴', '功能正常，附原装皮套', 'fair', 52000, '主校区', '艺术学院', '数码', 1, 2],
  ['考研数学全套复习资料', '含手写笔记与错题本，字迹清晰', 'good', 5500, '东校区', '物理学院', '文具', 2, 2],
  ['校园音乐节学生票 ×2', '本周六晚场，可当面交易', 'new', 12000, '主校区', '文学与传媒学院', '票券', 2, 2],
  ['无线蓝牙耳机（降噪）', '续航良好，附充电仓，九成新', 'like_new', 19900, '主校区', '电子信息工程学院', '数码', 3, 3],
  ['四六级真题与词汇书套装', '真题已做完，词汇书九成新，可拆卖', 'good', 3200, '东校区', '外国语学院', '图书', 5, 3],
  ['折叠自行车头盔', '均码可调，一次未摔，附反光条', 'like_new', 6500, '南校区', '环境科学与工程学院', '出行', 2, 3],
  ['香薰加湿器（小型）', '宿舍桌面款，带夜灯，全新', 'new', 4900, '北校区', '生命科学学院', '生活', 3, 3],
  ['演出 Cosplay 服装一套', '社团演出用，M 码，配件齐全', 'good', 11000, '主校区', '国际教育学院', '服饰', 1, 3],
  ['考研政治书 + 手写笔记', '核心考案与冲刺卷，重点整理完整', 'fair', 2500, '东校区', '马克思主义学院', '图书', 3, 3],
  ['实验室白大褂（长袖 M 码）', '实验课用，干净无污渍', 'good', 3800, '西校区', '化学化工学院', '服饰', 2, 3],
  ['多肉植物 + 陶瓷花盆', '好养活，桌面绿植，带接水盘', 'good', 1800, '西校区', '生命科学学院', '其他', 4, 3],
];

function seedProductsIfEmpty(database) {
  const { c } = database.prepare('SELECT COUNT(*) AS c FROM products').get();
  if (c > 0) return;
  const now = Date.now();
  const ensureSeedSeller = (studentId, name) => {
    const existing = database.prepare('SELECT id FROM accounts WHERE student_id = ?').get(studentId);
    if (existing) return existing.id;
    return database.prepare(
      'INSERT INTO accounts(student_id, name, role, credit_score, created_at) VALUES(?,?,?,?,?)'
    ).run(studentId, name, 'student', 100, now).lastInsertRowid;
  };
  const sellerIds = [
    ensureSeedSeller('SEED-SELLER', '校园小站'),
    ensureSeedSeller('SEED-SELLER-2', '东区学长'),
    ensureSeedSeller('SEED-SELLER-3', '西区学姐'),
    ensureSeedSeller('SEED-SELLER-4', '南区同学'),
  ];
  const ins = database.prepare(`INSERT INTO products
    (title, description, condition, price_cents, campus, department, category, status, seller_id, stock, created_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`);
  SEED_CATALOG.forEach(([title, description, condition, priceCents, campus, department, category, stock, sellerIndex], index) => {
    ins.run(title, description, condition, priceCents, campus, department, category, 'published', sellerIds[sellerIndex], stock, now + index);
  });
}

const db = openWebDb(DB_PATH);
migrateWeb(db);
seedProductsIfEmpty(db);

function now() { return Date.now(); }
function newToken() { return randomBytes(24).toString('hex'); }

function setSession(res, accountId) {
  const token = newToken();
  const expiresAt = now() + SESSION_TTL_MS;
  db.prepare('INSERT INTO sessions(token, account_id, created_at, expires_at) VALUES(?,?,?,?)')
    .run(token, accountId, now(), expiresAt);
  res.setHeader('Set-Cookie', `sid=${token}; HttpOnly; Path=/; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}; SameSite=Lax`);
}

function getAccount(req) {
  const cookie = req.headers.cookie || '';
  const m = /(?:^|;\s*)sid=([^;]+)/.exec(cookie);
  if (!m) return null;
  const token = m[1];
  const sess = db.prepare('SELECT * FROM sessions WHERE token = ?').get(token);
  if (!sess) return null;
  if (sess.expires_at < now()) {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    return null;
  }
  const acc = db.prepare('SELECT * FROM accounts WHERE id = ?').get(sess.account_id);
  if (!acc) return null;
  return { account_id: acc.id, name: acc.name, student_id: acc.student_id, role: acc.role, credit_score: acc.credit_score };
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > BODY_LIMIT) reject(new Error('body too large')); });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

function parseForm(body) {
  const out = {};
  for (const [k, v] of new URLSearchParams(body)) out[k] = v;
  return out;
}

function redirect(res, path) {
  res.writeHead(302, { Location: path });
  res.end();
}

function sendHtml(res, status, html) {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(html);
}

function notice(res, status, title, message, account) {
  const cls = status >= 400 ? 'err' : 'ok';
  return sendHtml(res, status, layout(title, `<div class="card"><h2>${escapeHtml(title)}</h2><div class="alert ${cls}">${escapeHtml(message)}</div><p><a href="/">返回首页</a></p></div>`, account));
}

function inTx(fn) {
  db.prepare('BEGIN IMMEDIATE');
  try { const r = fn(); db.prepare('COMMIT'); return r; } catch (e) { try { db.prepare('ROLLBACK'); } catch {} throw e; }
}

function orderItems(orderId) { return db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(orderId); }

async function handle(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const path = url.pathname;
  const method = req.method;

  // ---------- 健康检查 ----------
  if (method === 'GET' && path === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok' }));
    return;
  }
  if (method === 'GET' && path === '/readyz') {
    let ready = true;
    try { db.prepare('SELECT COUNT(*) AS c FROM products').get(); } catch { ready = false; }
    res.writeHead(ready ? 200 : 503, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: ready ? 'ready' : 'not_ready' }));
    return;
  }

  // ---------- 图片（SQLite 中 base64 存储） ----------
  const imgMatch = /^\/images\/(\d+)$/.exec(path);
  if (method === 'GET' && imgMatch) {
    const row = db.prepare('SELECT mime, data FROM product_images WHERE id = ?').get(Number(imgMatch[1]));
    if (!row) { res.writeHead(404).end(); return; }
    const buf = Buffer.from(row.data, 'base64');
    res.writeHead(200, { 'Content-Type': row.mime || 'image/jpeg', 'Content-Length': buf.length, 'Cache-Control': 'private, max-age=3600' });
    res.end(buf);
    return;
  }

  const account = getAccount(req);

  // ---------- 页面 ----------
  if (method === 'GET' && path === '/') return sendHtml(res, 200, pageHome(db, account));
  if (method === 'GET' && path === '/products') return sendHtml(res, 200, pageProducts(db, url.searchParams, account));
  if (method === 'GET' && /^\/products\/\d+$/.test(path)) {
    return sendHtml(res, 200, pageProductDetail(db, Number(path.split('/')[2]), account));
  }
  if (method === 'GET' && path === '/cart') return sendHtml(res, 200, pageCart(db, account));
  if (method === 'GET' && path === '/orders') return sendHtml(res, 200, pageOrders(db, account));
  if (method === 'GET' && path === '/profile') return sendHtml(res, 200, pageProfile(db, account));
  if (method === 'GET' && path === '/seller') {
    return sendHtml(res, 200, pageSeller(db, account, url.searchParams.get('msg') || '', url.searchParams.get('err') === '1'));
  }
  if (method === 'GET' && path === '/admin') return sendHtml(res, 200, pageAdmin(db, account, url.searchParams.get('msg') || '', url.searchParams.get('err') === '1'));
  if (method === 'GET' && path === '/messages') return sendHtml(res, 200, pageMessages(db, account, url.searchParams.get('order')));
  if (method === 'GET' && path === '/complaints') return sendHtml(res, 200, pageComplaints(db, account));
  if (method === 'GET' && /^\/pay\/\d+$/.test(path)) {
    if (!account) return redirect(res, '/profile?next=' + encodeURIComponent(path));
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(Number(path.split('/')[2]));
    if (!order || order.buyer_id !== account.account_id) return notice(res, 404, '订单不存在', '订单不存在或无权访问。', account);
    return sendHtml(res, 200, pagePay(db, order, account));
  }
  if (method === 'GET' && path === '/logout') {
    const cookie = req.headers.cookie || '';
    const m = /(?:^|;\s*)sid=([^;]+)/.exec(cookie);
    if (m) db.prepare('DELETE FROM sessions WHERE token = ?').run(m[1]);
    res.setHeader('Set-Cookie', 'sid=; HttpOnly; Path=/; Max-Age=0');
    return redirect(res, '/');
  }

  // ---------- 登录 ----------
  if (method === 'POST' && path === '/login') {
    const form = parseForm(await readBody(req));
    const studentId = (form.studentId || '').trim();
    const name = (form.name || '').trim();
    if (!studentId || !name) return sendHtml(res, 400, pageProfile(db, null, '学号与姓名不能为空', true));
    let acc = db.prepare('SELECT * FROM accounts WHERE student_id = ?').get(studentId);
    const wantAdmin = studentId === 'admin';
    if (!acc) {
      const id = db.prepare(
        "INSERT INTO accounts(student_id, name, role, credit_score, created_at) VALUES(?,?,?,?,?)"
      ).run(studentId, name, wantAdmin ? 'admin' : 'student', 100, now()).lastInsertRowid;
      acc = { id, name, student_id: studentId, role: wantAdmin ? 'admin' : 'student', credit_score: 100 };
    } else {
      const role = wantAdmin ? 'admin' : acc.role;
      if (acc.name !== name || acc.role !== role) {
        db.prepare('UPDATE accounts SET name = ?, role = ? WHERE id = ?').run(name, role, acc.id);
      }
    }
    setSession(res, acc.id);
    return redirect(res, '/profile');
  }

  // 未登录的写操作/受保护页面：引导到登录入口。
  if (!account) return redirect(res, '/profile?next=' + encodeURIComponent(path));

  // ---------- 购物车 ----------
  if (method === 'POST' && path === '/cart/add') {
    const form = parseForm(await readBody(req));
    const productId = Number(form.product_id);
    const quantity = Math.max(1, Math.floor(Number(form.quantity) || 1));
    const p = db.prepare('SELECT * FROM products WHERE id = ?').get(productId);
    if (!p || p.status !== 'published') {
      return sendHtml(res, 404, layout('错误', '<div class="card">商品不存在或已下架。</div>', account));
    }
    inTx(() => {
      const existing = db.prepare('SELECT * FROM cart_items WHERE account_id = ? AND product_id = ?').get(account.account_id, productId);
      if (existing) db.prepare('UPDATE cart_items SET quantity = ? WHERE id = ?').run(existing.quantity + quantity, existing.id);
      else db.prepare('INSERT INTO cart_items(account_id, product_id, quantity, created_at) VALUES(?,?,?,?)').run(account.account_id, productId, quantity, now());
    });
    return redirect(res, '/cart');
  }
  if (method === 'POST' && path === '/cart/remove') {
    const form = parseForm(await readBody(req));
    db.prepare('DELETE FROM cart_items WHERE account_id = ? AND product_id = ?').run(account.account_id, Number(form.product_id));
    return redirect(res, '/cart');
  }

  // ---------- 下单（事务内原子预占库存） ----------
  if (method === 'POST' && path === '/orders/place') {
    let result;
    try {
      result = inTx(() => {
        const items = db.prepare('SELECT * FROM cart_items WHERE account_id = ?').all(account.account_id);
        if (items.length === 0) return { kind: 'empty' };
        for (const it of items) {
          const p = db.prepare('SELECT * FROM products WHERE id = ?').get(it.product_id);
          if (!p || p.status !== 'published' || p.stock == null || p.stock < it.quantity) {
            return { kind: 'short', title: p ? p.title : '未知' };
          }
        }
        let total = 0;
        for (const it of items) {
          const p = db.prepare('SELECT * FROM products WHERE id = ?').get(it.product_id);
          total += p.price_cents * it.quantity;
          db.prepare('UPDATE products SET stock = stock - ? WHERE id = ?').run(it.quantity, it.product_id);
        }
        const orderNo = 'ORD' + now() + randomBytes(4).toString('hex');
        const orderId = db.prepare('INSERT INTO orders(order_no, buyer_id, status, total_cents, created_at, updated_at) VALUES(?,?,?,?,?,?)')
          .run(orderNo, account.account_id, 'pending_payment', total, now(), now()).lastInsertRowid;
        for (const it of items) {
          const p = db.prepare('SELECT * FROM products WHERE id = ?').get(it.product_id);
          db.prepare('INSERT INTO order_items(order_id, product_id, title, price_cents, quantity) VALUES(?,?,?,?,?)').run(orderId, it.product_id, p.title, p.price_cents, it.quantity);
        }
        db.prepare('DELETE FROM cart_items WHERE account_id = ?').run(account.account_id);
        audit(db, account, 'order.place', orderNo, `下单 ${items.length} 件，合计 ${total} 分`);
        return { kind: 'ok', orderId };
      });
    } catch (e) {
      return notice(res, 500, '下单失败', e && e.message ? e.message : String(e), account);
    }
    if (result.kind === 'short') return sendHtml(res, 409, layout('下单失败', `<div class="card alert err">商品「${escapeHtml(result.title)}」库存不足，下单失败。</div>`, account));
    if (result.kind === 'empty') return redirect(res, '/cart');
    return redirect(res, '/orders');
  }

  // ---------- 订单动作 ----------
  const orderAction = /^\/orders\/(\d+)\/(cancel|confirm|after-sale|review)$/.exec(path);
  if (method === 'POST' && orderAction) {
    const orderId = Number(orderAction[1]);
    const action = orderAction[2];
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
    if (!order || order.buyer_id !== account.account_id) return notice(res, 404, '订单不存在', '订单不存在或无权操作。', account);
    const form = parseForm(await readBody(req));
    if (action === 'cancel') {
      if (order.status !== 'pending_payment') return notice(res, 409, '无法取消', '只有待付款订单可以取消。', account);
      inTx(() => {
        for (const it of orderItems(orderId)) db.prepare('UPDATE products SET stock = stock + ? WHERE id = ?').run(it.quantity, it.product_id);
        db.prepare("UPDATE orders SET status = 'cancelled', updated_at = ? WHERE id = ?").run(now(), orderId);
        audit(db, account, 'order.cancel', order.order_no, '买家取消订单，库存已回补');
      });
      return redirect(res, '/orders');
    }
    if (action === 'confirm') {
      if (order.status !== 'pending_delivery') return notice(res, 409, '无法确认收货', '只有待交付订单可以确认收货。', account);
      inTx(() => {
        db.prepare("UPDATE orders SET status = 'completed', updated_at = ? WHERE id = ?").run(now(), orderId);
        const sellers = new Set(orderItems(orderId).map(it => db.prepare('SELECT seller_id FROM products WHERE id = ?').get(it.product_id)?.seller_id).filter(Boolean));
        for (const sid of sellers) db.prepare('UPDATE accounts SET credit_score = credit_score + 1 WHERE id = ?').run(sid);
        audit(db, account, 'order.confirm', order.order_no, '买家确认收货，订单完成');
      });
      return redirect(res, '/orders');
    }
    if (action === 'after-sale') {
      if (!['paid', 'pending_delivery', 'completed'].includes(order.status)) return notice(res, 409, '无法申请售后', '当前订单状态不支持申请售后。', account);
      inTx(() => {
        db.prepare("UPDATE orders SET status = 'after_sale', updated_at = ? WHERE id = ?").run(now(), orderId);
        audit(db, account, 'order.after_sale', order.order_no, '买家申请售后');
      });
      return redirect(res, '/orders');
    }
    if (action === 'review') {
      if (order.status !== 'completed') return notice(res, 409, '无法评价', '订单完成后才能评价。', account);
      const existing = db.prepare('SELECT id FROM reviews WHERE order_id = ? AND reviewer_id = ?').get(orderId, account.account_id);
      if (existing) return notice(res, 409, '已评价', '同一订单每人只能评价一次。', account);
      const rating = Math.min(5, Math.max(1, Math.round(Number(form.rating) || 5)));
      const body = String(form.body || '').slice(0, 500);
      const first = orderItems(orderId)[0];
      inTx(() => {
        db.prepare('INSERT INTO reviews(order_id, product_id, reviewer_id, rating, body, created_at) VALUES(?,?,?,?,?,?)')
          .run(orderId, first ? first.product_id : 0, account.account_id, rating, body, now());
        if (first) db.prepare('UPDATE products SET created_at = created_at WHERE id = ?').run(first.product_id);
        audit(db, account, 'order.review', order.order_no, `评价 ${rating} 星`);
      });
      return redirect(res, '/orders');
    }
  }

  // ---------- 沙箱支付（幂等：同一订单只入账一次） ----------
  const payMatch = /^\/pay\/(\d+)$/.exec(path);
  if (method === 'POST' && payMatch) {
    const orderId = Number(payMatch[1]);
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
    if (!order || order.buyer_id !== account.account_id) return notice(res, 404, '订单不存在', '订单不存在或无权支付。', account);
    if (order.status !== 'pending_payment') return redirect(res, '/orders');
    inTx(() => {
      const idem = 'PAY-' + order.order_no;
      const paid = db.prepare('SELECT id FROM payments WHERE order_id = ? OR idem_key = ?').get(orderId, idem);
      if (!paid) {
        db.prepare('INSERT INTO payments(order_id, amount_cents, status, idem_key, paid_at) VALUES(?,?,?,?,?)').run(orderId, order.total_cents, 'succeeded', idem, now());
        db.prepare("UPDATE orders SET status = 'paid', updated_at = ? WHERE id = ?").run(now(), orderId);
        audit(db, account, 'payment.sandbox', order.order_no, `沙箱支付成功 ${order.total_cents} 分（幂等键 ${idem}）`);
      }
    });
    return redirect(res, '/orders');
  }

  // ---------- 卖家中心 ----------
  if (method === 'POST' && path === '/seller/publish') {
    const form = parseForm(await readBody(req));
    const title = String(form.title || '').trim().slice(0, 80);
    const priceCents = Math.round(Number(form.price) * 100);
    const campus = String(form.campus || '').trim().slice(0, 40);
    const stock = Math.max(1, Math.min(999, Math.floor(Number(form.stock) || 1)));
    if (!title || !Number.isFinite(priceCents) || priceCents <= 0 || !campus) {
      return redirect(res, '/seller?err=1&msg=' + encodeURIComponent('请填写标题、正数价格与校区'));
    }
    let images = [];
    try { const parsed = JSON.parse(form.images || '[]'); if (Array.isArray(parsed)) images = parsed.slice(0, 3); } catch { images = []; }
    let productId;
    inTx(() => {
      productId = db.prepare(`INSERT INTO products(title, description, condition, price_cents, campus, department, category, status, seller_id, stock, created_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(title, String(form.description || '').slice(0, 500), ['new', 'like_new', 'good', 'fair'].includes(form.condition) ? form.condition : 'good',
        priceCents, campus, String(form.department || '').slice(0, 40), String(form.category || '').slice(0, 40), 'pending_review', account.account_id, stock, now()).lastInsertRowid;
      for (const dataUrl of images) {
        const m = /^data:(image\/[a-z+.-]+);base64,(.+)$/i.exec(String(dataUrl || ''));
        if (m && m[2].length <= 1500000) db.prepare('INSERT INTO product_images(product_id, mime, data, created_at) VALUES(?,?,?,?)').run(productId, m[1], m[2], now());
      }
      audit(db, account, 'product.publish', `product#${productId}`, `发布「${title}」，待运营审核`);
    });
    return redirect(res, '/seller?msg=' + encodeURIComponent('已提交发布，等待运营审核'));
  }

  const sellerProduct = /^\/seller\/products\/(\d+)\/status$/.exec(path);
  if (method === 'POST' && sellerProduct) {
    const id = Number(sellerProduct[1]);
    const p = db.prepare('SELECT * FROM products WHERE id = ? AND seller_id = ?').get(id, account.account_id);
    if (!p) return notice(res, 404, '商品不存在', '商品不存在或不属于你。', account);
    const form = parseForm(await readBody(req));
    if (form.action === 'off' && p.status === 'published') {
      db.prepare("UPDATE products SET status = 'off_shelf', status_reason = ? WHERE id = ?").run('卖家主动下架', id);
      audit(db, account, 'product.off', `product#${id}`, '卖家下架商品');
    } else if (form.action === 'on' && p.status === 'off_shelf') {
      db.prepare("UPDATE products SET status = 'published', status_reason = '' WHERE id = ?").run(id);
      audit(db, account, 'product.on', `product#${id}`, '卖家重新上架商品');
    }
    return redirect(res, '/seller');
  }

  const shipMatch = /^\/seller\/orders\/(\d+)\/ship$/.exec(path);
  if (method === 'POST' && shipMatch) {
    const orderId = Number(shipMatch[1]);
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
    const mine = order && db.prepare(`SELECT 1 AS x FROM order_items oi JOIN products p ON p.id = oi.product_id WHERE oi.order_id = ? AND p.seller_id = ? LIMIT 1`).get(orderId, account.account_id);
    if (!order || !mine) return notice(res, 404, '订单不存在', '订单不存在或不属于你的商品。', account);
    if (order.status !== 'paid') return notice(res, 409, '无法发货', '只有已付款订单可以发货。', account);
    db.prepare("UPDATE orders SET status = 'pending_delivery', updated_at = ? WHERE id = ?").run(now(), orderId);
    audit(db, account, 'order.ship', order.order_no, '卖家发货（校内自提交接）');
    return redirect(res, '/seller?msg=' + encodeURIComponent('已发货'));
  }

  // ---------- 站内消息 / 投诉 ----------
  if (method === 'POST' && path === '/messages') {
    const form = parseForm(await readBody(req));
    const orderId = Number(form.order_id);
    const body = String(form.body || '').trim().slice(0, 500);
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
    const mine = order && (order.buyer_id === account.account_id || db.prepare(`SELECT 1 AS x FROM order_items oi JOIN products p ON p.id = oi.product_id WHERE oi.order_id = ? AND p.seller_id = ? LIMIT 1`).get(orderId, account.account_id));
    if (!order || !mine) return notice(res, 403, '无权操作', '只能在自己参与的订单内发消息。', account);
    if (body) {
      db.prepare('INSERT INTO messages(order_id, sender_id, body, created_at) VALUES(?,?,?,?)').run(orderId, account.account_id, body, now());
      audit(db, account, 'message.send', order.order_no, body.slice(0, 60));
    }
    return redirect(res, `/messages?order=${orderId}`);
  }

  if (method === 'POST' && path === '/complaints') {
    const form = parseForm(await readBody(req));
    const productId = Number(form.product_id);
    const reason = String(form.reason || '').trim().slice(0, 500);
    const p = db.prepare('SELECT * FROM products WHERE id = ?').get(productId);
    if (!p || !reason) return notice(res, 400, '投诉无效', '商品不存在或投诉原因不能为空。', account);
    db.prepare('INSERT INTO complaints(reporter_id, product_id, reason, status, created_at) VALUES(?,?,?,?,?)').run(account.account_id, productId, reason, 'open', now());
    audit(db, account, 'complaint.create', `product#${productId}`, reason.slice(0, 80));
    return redirect(res, '/complaints');
  }

  // ---------- 运营后台 ----------
  if (path.startsWith('/admin/')) {
    if (account.role !== 'admin') {
      audit(db, account, 'admin.denied', path, '越权访问运营后台被拒绝');
      return sendHtml(res, 403, pageAdmin(db, account, '越权访问：需要运营管理员权限', true));
    }
    const admAct = /^\/admin\/(products|complaints|orders)\/(\d+)\/(approve|reject|off|resolve|after-sale-resolve)$/.exec(path);
    if (method === 'POST' && admAct) {
      const id = Number(admAct[2]);
      const act = admAct[3];
      const form = parseForm(await readBody(req));
      if (admAct[1] === 'products' && act === 'approve') {
        db.prepare("UPDATE products SET status = 'published', status_reason = '' WHERE id = ? AND status = 'pending_review'").run(id);
        audit(db, account, 'admin.product.approve', `product#${id}`, '审核通过，商品上架');
      } else if (admAct[1] === 'products' && act === 'reject') {
        db.prepare("UPDATE products SET status = 'rejected', status_reason = ? WHERE id = ? AND status = 'pending_review'").run(String(form.reason || '不符合发布规范').slice(0, 100), id);
        audit(db, account, 'admin.product.reject', `product#${id}`, String(form.reason || '不符合发布规范').slice(0, 100));
      } else if (admAct[1] === 'products' && act === 'off') {
        db.prepare("UPDATE products SET status = 'off_shelf', status_reason = ? WHERE id = ? AND status = 'published'").run(String(form.reason || '违规下架').slice(0, 100), id);
        audit(db, account, 'admin.product.off', `product#${id}`, String(form.reason || '违规下架').slice(0, 100));
      } else if (admAct[1] === 'complaints' && act === 'resolve') {
        db.prepare("UPDATE complaints SET status = 'resolved', resolution = ?, resolved_at = ? WHERE id = ?").run(String(form.resolution || '已处理').slice(0, 200), now(), id);
        audit(db, account, 'admin.complaint.resolve', `complaint#${id}`, String(form.resolution || '已处理').slice(0, 100));
      } else if (admAct[1] === 'orders' && act === 'after-sale-resolve') {
        const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
        if (o) { db.prepare("UPDATE orders SET status = 'completed', updated_at = ? WHERE id = ? AND status = 'after_sale'").run(now(), id); audit(db, account, 'admin.after_sale.resolve', o.order_no, '售后处理完成，订单回到已完成'); }
      }
      return redirect(res, '/admin?msg=' + encodeURIComponent('操作已执行并写入审计日志'));
    }
    return notice(res, 404, '未找到', '未知的管理操作。', account);
  }

  sendHtml(res, 404, layout('未找到', '<div class="card">页面不存在。</div>', account));
}

const server = createServer((req, res) => {
  handle(req, res).catch((e) => {
    try {
      sendHtml(res, 500, layout('服务器错误', `<div class="card alert err">${escapeHtml(e && e.message ? e.message : String(e))}</div>`, null));
    } catch {
      res.writeHead(500).end();
    }
  });
});

server.listen(PORT, HOST, () => {
  console.log(`[web] 校园二手交易平台已启动: http://${HOST}:${PORT} (DB=${DB_PATH})`);
});

// 可测试性：导出句柄，供集成测试复用。
export { server, db, seedProductsIfEmpty, getAccount, setSession };
