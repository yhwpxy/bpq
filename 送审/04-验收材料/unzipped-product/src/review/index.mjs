// src/review/index.mjs
// 评价与投诉工单模块统一入口（P2.T8，覆盖 FR-09、FR-10）。
// 提供 createReviewLayer(db)：将某个 node:sqlite DatabaseSync 实例绑定为评价/投诉服务，
// 并在绑定前执行幂等 schema 迁移（migrateReview）。
// fileScope: src/review/**

import {
  migrateReview,
  createReview,
  getReview,
  listReviewsByOrder,
  listReviewsForAccount,
  getCreditScore,
  createComplaint,
  getComplaint,
  listComplaints,
  listComplaintHistory,
  escalateComplaint,
  resolveComplaint,
  escalateOverdueComplaints,
  REVIEW_RATING,
  CREDIT_DELTA,
  COMPLAINT_TARGET,
} from './p2-t8-impl.mjs';

/**
 * 绑定评价/投诉服务层到指定数据库连接，并在绑定前执行幂等迁移。
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function createReviewLayer(db) {
  migrateReview(db);
  return {
    // 评价（FR-09）
    createReview: (args) => createReview(db, args),
    getReview: (reviewId) => getReview(db, reviewId),
    listReviewsByOrder: (orderId) => listReviewsByOrder(db, orderId),
    listReviewsForAccount: (revieweeId) => listReviewsForAccount(db, revieweeId),
    getCreditScore: (accountId) => getCreditScore(db, accountId),
    // 投诉（FR-10）
    createComplaint: (args) => createComplaint(db, args),
    getComplaint: (complaintId) => getComplaint(db, complaintId),
    listComplaints: (args) => listComplaints(db, args),
    listComplaintHistory: (complaintId) => listComplaintHistory(db, complaintId),
    escalateComplaint: (complaintId, actorId, reason) => escalateComplaint(db, complaintId, actorId, reason),
    resolveComplaint: (complaintId, actorId, reason) => resolveComplaint(db, complaintId, actorId, reason),
    escalateOverdueComplaints: (args) => escalateOverdueComplaints(db, args),
  };
}

export * from './p2-t8-impl.mjs';
