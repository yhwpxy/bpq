// src/cart/index.mjs
// 购物车与下单模块统一入口（P2.T4）。
// fileScope: src/cart/**
//
// 对外接口分两套（均指向同一实现，语义一致）：
//   1) 类式：CartOrderService / createCartOrderModule(db)
//   2) 函数式 db-first：addToCart / placeOrder / cancelOrder ...（与数据层契约对齐）

export {
  CartOrderService,
  createCartOrderModule,
  genOrderNo,
  toCartItemDto,
  toOrderDto,
  // 函数式 db-first 便捷接口
  addToCart,
  setCartQuantity,
  getCart,
  placeOrder,
  getOrder,
  getOrderByNo,
  getOrderItems,
  listOrdersByBuyer,
  transitionOrder,
  cancelOrder,
  // 金额工具（整数分）
  addCents,
  mulCents,
  subCents,
  sumCents,
} from './p2-t4-impl.mjs';
