/**
 * 多工作区平铺 —— 活动流与派单视觉事件。
 *
 * 活动流给右侧栏看，视觉事件给平铺面板播流星；两者都不进模型上下文。方法接收
 * `service`，由 `PaneDispatchService` 保留同名门面方法。
 *
 * @module @local/dsh-split-workspaces/host-service-activity
 */

import { appendActivity, saveActivity } from './host.activity.js';

/** 记一条活动流事件。 */
export function recordActivity(service, kind, source, target, detail) {
  if (typeof target !== 'string' || target === '') return;
  appendActivity(service.activity, kind, source, target, detail);
  saveActivity(service.activity.events);
}

/** 取 `since` 之后的活动流事件。 */
export function readActivity(service, request) {
  const raw = Number(request?.since);
  const since = Number.isFinite(raw) ? raw : 0;
  return {
    events: service.activity.events.filter((event) => event.seq > since),
    latest: service.activity.seq,
  };
}

/** 取 `since` 之后的派单视觉事件。 */
export function pullVisual(service, request) {
  const raw = Number(request?.since);
  const since = Number.isFinite(raw) ? raw : 0;
  return {
    events: service.visualEvents.filter((event) => event.seq > since),
    latest: service.visualSeq,
  };
}
