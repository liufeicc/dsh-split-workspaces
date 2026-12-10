/**
 * 多工作区平铺 —— 布局文件的远程读写门面。
 *
 * 布局存在 Host 磁盘上（`storages/pane_layout.json`），不是浏览器 localStorage：
 * 桌面版重启会换端口，localStorage 按 origin 隔离，旧布局读不到。这里只做
 * 「读文件 / 写文件」，字段版本与降级由客户端 `client.layout.js` 负责。
 *
 * 方法接收 `service`，由 `PaneDispatchService` 保留同名门面方法。
 *
 * @module @local/dsh-split-workspaces/host-service-layout
 */

import { loadLayoutFile, saveLayoutFile } from './host.layout.js';

/** 读当前 profile 的平铺布局；没有保存过时返回 null。 */
export function readLayout(service, request) {
  void request;
  return loadLayoutFile();
}

/** 覆盖保存当前布局；写盘失败时抛错，让远程调用返回明确错误。 */
export function writeLayout(service, request) {
  if (!saveLayoutFile(request?.layout)) {
    throw new Error('paneDispatch.writeLayout: layout could not be saved');
  }
  return { ok: true };
}
