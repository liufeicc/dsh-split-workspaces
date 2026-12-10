/**
 * 多工作区平铺 —— 绑定表的两个只读视图与订阅。
 *
 * `snapshotOwners` 把内存绑定表翻成落盘格式；`relations` 把「派出方 → 目标」翻成
 * 人话；`onChange` 是绑定变化后的回调注册。三者都不改业务状态。
 *
 * 方法接收 `service`，由 `PaneDispatchService` 保留同名门面方法。
 *
 * @module @local/dsh-split-workspaces/host-service-relations
 */

/** 订阅「某个发起方的绑定变了」。 */
export function onChange(service, listener) {
  service.listeners.add(listener);
  return () => {
    service.listeners.delete(listener);
  };
}

/** 把当前内存里的绑定表原样写成落盘格式。 */
export function snapshotOwners(service) {
  const owners = [];
  for (const [id, targets] of service.bindings) {
    owners.push({
      id,
      label: service.labels.get(id) ?? id,
      targets: targets.map((item) => (item.note === undefined
        ? { id: item.id, label: item.label }
        : { id: item.id, label: item.label, note: item.note })),
    });
  }
  return owners;
}

/** 现有的委派关系，写成 `派出方 → 目标1、目标2`。 */
export function relations(service) {
  const list = [];
  for (const [owner, targets] of service.bindings) {
    const from = service.labels.get(owner) ?? owner;
    list.push({ from, to: targets.map((item) => item.label) });
  }
  return list;
}
