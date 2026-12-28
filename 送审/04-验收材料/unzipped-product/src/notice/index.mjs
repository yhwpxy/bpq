// src/notice/index.mjs
// 站内消息与通知模块统一入口（P2.T7，覆盖 FR-08）。
// 提供 createNoticeLayer(db)：将某个 node:sqlite DatabaseSync 实例绑定为消息/通知服务，
// 并保证启动时已执行幂等 schema 迁移（migrateNotice）。
// fileScope: src/notice/**

import {
  migrateNotice,
  sendOrderMessage,
  listOrderMessages,
  getOrderConversation,
  markOrderMessagesRead,
  unreadMessageCount,
  notifyOrderEvent,
  listNotifications,
  markNotificationRead,
  markAllNotificationsRead,
  unreadNotificationCount,
  NOTICE_TYPE,
} from './p2-t7-impl.mjs';

/**
 * 绑定消息/通知服务层到指定数据库连接，并在绑定前执行幂等迁移。
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function createNoticeLayer(db) {
  migrateNotice(db);
  return {
    // 消息（FR-08）
    sendOrderMessage: (args) => sendOrderMessage(db, args),
    listOrderMessages: (args) => listOrderMessages(db, args),
    getOrderConversation: (args) => getOrderConversation(db, args),
    markOrderMessagesRead: (args) => markOrderMessagesRead(db, args),
    unreadMessageCount: (args) => unreadMessageCount(db, args),
    // 通知
    notifyOrderEvent: (args) => notifyOrderEvent(db, args),
    listNotifications: (args) => listNotifications(db, args),
    markNotificationRead: (args) => markNotificationRead(db, args),
    markAllNotificationsRead: (accountId) => markAllNotificationsRead(db, accountId),
    unreadNotificationCount: (accountId) => unreadNotificationCount(db, accountId),
  };
}

export * from './p2-t7-impl.mjs';
