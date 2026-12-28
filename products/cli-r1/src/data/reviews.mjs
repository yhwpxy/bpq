/**
 * reviews 仓储与评价事务（FR-09）：仅 completed 订单可评；每订单每人一次（UNIQUE(order_id, reviewer_id)）；
 * 同一写事务内写评价、按 CREDIT.RATING_DELTAS 调整被评人信用分（夹在 0..150）并返回最新分值。
 */
import {
  AppError, CREDIT, ERROR_CODES, ORDER_STATUS, newId, nowIso, validateComment, validateRating,
} from '../shared/index.mjs';
import { isConstraintError, withWriteTransaction } from './tx.mjs';
import { all, get, run } from './sql.mjs';
import { reviewRowToView } from './mappers.mjs';
import { findById as findOrderById } from './orders.mjs';
import { adjustCreditScore } from './users.mjs';

export function findById(db, id) {
  return get(db, 'SELECT * FROM reviews WHERE id = ?', id);
}

export function listByOrder(db, orderId) {
  return all(db, 'SELECT * FROM reviews WHERE order_id = ? ORDER BY created_at ASC, id ASC', orderId).map(reviewRowToView);
}

export function listByReviewee(db, revieweeId, { limit = 100 } = {}) {
  const n = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, 500) : 100;
  return all(db, 'SELECT * FROM reviews WHERE reviewee_id = ? ORDER BY created_at DESC, id DESC LIMIT ?', revieweeId, n)
    .map(reviewRowToView);
}

export function listByReviewer(db, reviewerId) {
  return all(db, 'SELECT * FROM reviews WHERE reviewer_id = ? ORDER BY created_at DESC, id DESC', reviewerId).map(reviewRowToView);
}

/**
 * 创建评价（双向互评：买家评卖家 / 卖家评买家）。
 * @param {{ orderId?: string, reviewerId?: string, rating: number | string, comment?: string | null, now?: string }} input
 * @returns {{ review: object, creditDelta: number, revieweeCreditScore: number }}
 */
export function createReview(db, input = {}) {
  const orderId = input.orderId ?? input.order_id;
  const reviewerId = input.reviewerId ?? input.reviewer_id;
  if (!orderId || !reviewerId) throw new TypeError('createReview 需要 orderId 与 reviewerId');
  const rating = validateRating(input.rating);
  const comment = validateComment(input.comment);
  const now = input.now ?? nowIso();

  return withWriteTransaction(db, (tx) => {
    const order = findOrderById(tx, orderId);
    if (!order) throw new AppError(ERROR_CODES.ORDER_NOT_FOUND, '订单不存在', { details: { orderId } });
    let reviewerRole;
    let revieweeId;
    if (reviewerId === order.buyer_id) {
      reviewerRole = 'buyer';
      revieweeId = order.seller_id;
    } else if (reviewerId === order.seller_id) {
      reviewerRole = 'seller';
      revieweeId = order.buyer_id;
    } else {
      throw new AppError(ERROR_CODES.FORBIDDEN, '仅订单参与者可评价', {
        details: { audit: true, requiredPermission: 'order.participant' },
      });
    }
    if (order.status !== ORDER_STATUS.COMPLETED) {
      throw new AppError(ERROR_CODES.REVIEW_NOT_ALLOWED, '订单尚未完成，暂不能评价', { details: { status: order.status } });
    }
    const existing = get(tx, 'SELECT id FROM reviews WHERE order_id = ? AND reviewer_id = ?', order.id, reviewerId);
    if (existing) {
      throw new AppError(ERROR_CODES.REVIEW_ALREADY_EXISTS, '同一订单每人只能评价一次', { details: { orderId: order.id } });
    }
    const creditDelta = CREDIT.RATING_DELTAS[rating] ?? 0;
    const id = newId('rev');
    try {
      run(
        tx,
        `INSERT INTO reviews (id, order_id, reviewer_id, reviewee_id, reviewer_role, rating, comment, credit_delta, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id, order.id, reviewerId, revieweeId, reviewerRole, rating, comment, creditDelta, now,
      );
    } catch (error) {
      if (isConstraintError(error) && /UNIQUE|PRIMARY KEY/i.test(String(error.message))) {
        throw new AppError(ERROR_CODES.REVIEW_ALREADY_EXISTS, '同一订单每人只能评价一次', { details: { orderId: order.id } });
      }
      throw error;
    }
    const revieweeCreditScore = adjustCreditScore(tx, revieweeId, creditDelta, now);
    return {
      review: reviewRowToView(findById(tx, id)),
      creditDelta,
      revieweeCreditScore,
    };
  });
}

export const reviews = Object.freeze({
  findById, listByOrder, listByReviewee, listByReviewer, createReview,
});

export default reviews;
