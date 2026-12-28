// src/data/_smoke.mjs
// P2.T10 本地自检脚本：端到端验证数据层在内存 SQLite 上可运行。
// 由宿主以 `node --test` 方式执行，断言失败即退出非零。不属于 test/** 验收切片。
import { openDb } from '../shared/db.mjs';
import { createDataLayer } from './index.mjs';

const db = openDb(':memory:');
const d = createDataLayer(db);

// 1) 登录 -> 会话
const login = d.loginByStudentId({ studentId: '20240001', name: '张三', dept: '计算机', campus: '本部' });
if (!login.token || login.account.role !== 'student') throw new Error('登录失败');
const acc = d.getAccountByToken(login.token);
if (!acc || acc.name !== '张三') throw new Error('令牌解析失败');

// 2) 发布商品
const p = d.createProduct({ sellerId: acc.id, title: '二手自行车', description: '九成新', priceCents: 12345, status: 'published' });
if (p.priceCents !== 12345) throw new Error('金额整数分存储失败');
d.setInventory(p.id, 3);

// 3) 搜索
const found = d.searchProducts({ keyword: '自行车', status: 'published' });
if (found.length !== 1) throw new Error('关键词搜索失败');

// 4) 下单（预占库存）
const order = d.placeOrder(acc.id, [{ productId: p.id, quantity: 2 }]);
if (order.status !== 'pending_payment' || order.totalCents !== 24690) throw new Error('下单/金额计算失败');

// 5) 支付回调幂等（需要正确签名）
const amountCents = order.totalCents;
const callbackToken = 'cb-token-1';
const signature = d.computePaymentSignature({ orderNo: order.orderNo, callbackToken, amountCents });
const r1 = d.payCallback({ orderNo: order.orderNo, callbackToken, amountCents, signature });
const r2 = d.payCallback({ orderNo: order.orderNo, callbackToken, amountCents, signature });
if (r1.duplicate !== false || r2.duplicate !== true) throw new Error('支付幂等失败');

// 6) 退款
const refund = d.refundOrder(order.id, acc.id, {});
if (refund.status !== 'succeeded' || refund.refundCents !== 24690) throw new Error('退款失败');

// 7) 状态机非法迁移（after_sale -> paid 非法）
let threw = false;
try { d.transitionOrder(order.id, 'paid', acc.id); } catch { threw = true; }
if (!threw) throw new Error('非法状态迁移未被拒绝');

// 8) 看板
const dash = d.opsDashboard({});
if (dash.gmvCents < 0) throw new Error('看板聚合失败');

console.log('P2.T10 smoke OK');
db.close();
