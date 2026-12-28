/**
 * SQLite 行（snake_case）→ API 视图（camelCase）映射。
 * 只做字段重命名与类型归一化（0/1 → boolean），不改变任何业务含义；
 * 敏感字段（密文、token_hash、callback_token）永不进入视图。
 */
import { ORDER_STATUS_LABELS, PRODUCT_CONDITION_LABELS, allowedActions } from '../shared/index.mjs';

export function toBool(value) {
  return value === true || value === 1 || value === '1';
}

/** users 行 → 公开用户对象（与 shared `toPublicUser` 形状一致，使用库内掩码列）。 */
export function userRowToPublic(row) {
  if (!row || typeof row !== 'object') return null;
  return {
    id: row.id ?? null,
    role: row.role ?? 'student',
    name: row.name ?? '',
    studentIdMasked: row.student_id_masked ?? '',
    phoneMasked: row.phone_masked ?? null,
    creditScore: row.credit_score ?? null,
    createdAt: row.created_at ?? null,
  };
}

/** product_images 行 → { id, url, sortOrder }。 */
export function imageRowToView(row) {
  return {
    id: row.id,
    url: `/uploads/${row.file_name}`,
    fileName: row.file_name,
    mimeType: row.mime_type,
    sizeBytes: row.size_bytes,
    width: row.width ?? null,
    height: row.height ?? null,
    sortOrder: row.sort_order ?? 0,
  };
}

/**
 * products 行 + 卖家/图片 → 契约商品对象。
 * @param {object} row products 行（可含 seller_name / seller_credit_score 联表列）
 * @param {{ seller?: object, images?: object[] }} [extra]
 */
export function productRowToView(row, { seller, images = [] } = {}) {
  if (!row || typeof row !== 'object') return null;
  const sellerRow = seller ?? {
    id: row.seller_id,
    name: row.seller_name ?? '',
    credit_score: row.seller_credit_score ?? null,
  };
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    condition: row.condition,
    conditionLabel: PRODUCT_CONDITION_LABELS[row.condition] ?? row.condition,
    priceCents: row.price_cents,
    campus: row.campus,
    category: row.category,
    department: row.department,
    stock: row.stock,
    status: row.status,
    fulfillment: row.fulfillment ?? 'campus_pickup',
    sellerId: row.seller_id,
    seller: {
      id: sellerRow.id ?? row.seller_id,
      name: sellerRow.name ?? '',
      creditScore: sellerRow.creditScore ?? sellerRow.credit_score ?? null,
    },
    images: images.map(imageRowToView),
    reviewReason: row.review_reason ?? null,
    reviewedBy: row.reviewed_by ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    publishedAt: row.published_at ?? null,
  };
}

/** order_items 行 → 订单明细视图。 */
export function orderItemRowToView(row) {
  return {
    productId: row.product_id,
    title: row.title_snapshot ?? row.title ?? '',
    imageUrl: row.image_snapshot ?? null,
    unitPriceCents: row.unit_price_cents,
    quantity: row.quantity,
    subtotalCents: row.subtotal_cents,
  };
}

/** orders 行 + order_items 行 → 契约订单对象。 */
export function orderRowToView(row, itemRows = []) {
  if (!row || typeof row !== 'object') return null;
  return {
    id: row.id,
    orderNo: row.order_no,
    buyerId: row.buyer_id,
    sellerId: row.seller_id,
    status: row.status,
    statusLabel: ORDER_STATUS_LABELS[row.status] ?? row.status,
    fulfillment: row.fulfillment ?? 'campus_pickup',
    pickupCampus: row.pickup_campus ?? null,
    items: (itemRows ?? []).map(orderItemRowToView),
    itemCount: row.item_count,
    itemsTotalCents: row.items_total_cents,
    totalCents: row.total_cents,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    paidAt: row.paid_at ?? null,
    deliveryStartedAt: row.delivery_started_at ?? null,
    completedAt: row.completed_at ?? null,
    afterSaleAt: row.after_sale_at ?? null,
    cancelledAt: row.cancelled_at ?? null,
    actions: allowedActions(row.status),
  };
}

/** payments 行 → 公开支付视图（绝不包含 callback_token）。 */
export function paymentRowToView(row) {
  if (!row || typeof row !== 'object') return null;
  return {
    id: row.id,
    orderId: row.order_id,
    orderNo: row.order_no,
    provider: row.provider,
    providerTransactionId: row.provider_transaction_id ?? null,
    amountCents: row.amount_cents,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    paidAt: row.paid_at ?? null,
  };
}

/** refunds 行 → 退款视图。 */
export function refundRowToView(row) {
  if (!row || typeof row !== 'object') return null;
  return {
    id: row.id,
    orderId: row.order_id,
    orderNo: row.order_no,
    requestedBy: row.requested_by,
    amountCents: row.amount_cents,
    orderAmountCents: row.order_amount_cents,
    shipped: toBool(row.shipped),
    feeCents: row.fee_cents,
    status: row.status,
    reason: row.reason ?? null,
    providerRefundId: row.provider_refund_id ?? null,
    failureReason: row.failure_reason ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at ?? null,
  };
}

/** refund_compensations 行 → 补偿任务视图。 */
export function compensationRowToView(row) {
  if (!row || typeof row !== 'object') return null;
  return {
    id: row.id,
    refundId: row.refund_id,
    orderId: row.order_id,
    orderNo: row.order_no,
    amountCents: row.amount_cents,
    status: row.status,
    attempts: row.attempts,
    lastError: row.last_error ?? null,
    nextRetryAt: row.next_retry_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    resolvedAt: row.resolved_at ?? null,
  };
}

/** reviews 行 → 评价视图。 */
export function reviewRowToView(row) {
  if (!row || typeof row !== 'object') return null;
  return {
    id: row.id,
    orderId: row.order_id,
    reviewerId: row.reviewer_id,
    revieweeId: row.reviewee_id,
    reviewerRole: row.reviewer_role,
    rating: row.rating,
    comment: row.comment ?? null,
    creditDelta: row.credit_delta,
    createdAt: row.created_at,
  };
}

/** order_messages 行 → 消息视图。 */
export function messageRowToView(row) {
  if (!row || typeof row !== 'object') return null;
  return {
    id: row.id,
    orderId: row.order_id,
    senderId: row.sender_id,
    senderRole: row.sender_role,
    body: row.body,
    createdAt: row.created_at,
  };
}

/** complaints 行 → 投诉视图。 */
export function complaintRowToView(row) {
  if (!row || typeof row !== 'object') return null;
  return {
    id: row.id,
    complainantId: row.complainant_id,
    targetType: row.target_type,
    targetProductId: row.target_product_id ?? null,
    targetSellerId: row.target_seller_id ?? null,
    orderId: row.order_id ?? null,
    reason: row.reason,
    status: row.status,
    slaDueAt: row.sla_due_at,
    escalatedAt: row.escalated_at ?? null,
    handledBy: row.handled_by ?? null,
    resolution: row.resolution ?? null,
    resolvedAt: row.resolved_at ?? null,
    handlingDurationMs: row.handling_duration_ms ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** audit_logs 行 → 审计日志视图（beforeState/afterState 保持数据库中的 JSON 文本）。 */
export function auditRowToView(row) {
  if (!row || typeof row !== 'object') return null;
  return {
    id: row.id,
    actorId: row.actor_id ?? null,
    actorRole: row.actor_role ?? null,
    action: row.action,
    objectType: row.object_type,
    objectId: row.object_id ?? null,
    orderNo: row.order_no ?? null,
    beforeState: row.before_state ?? null,
    afterState: row.after_state ?? null,
    reason: row.reason ?? null,
    ip: row.ip ?? null,
    createdAt: row.created_at,
  };
}
