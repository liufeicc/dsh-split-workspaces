/**
 * 任务分派画布的边几何：三次贝塞尔路径、中点与箭头尖。
 *
 * 单独一块的理由：它是纯数学，与画布状态无关；画布里的拖拽、自动滚动、右栏
 * 都会让它显得像「画布的一部分」，但它可以被任意一个渲染层复用。
 *
 * 用三次贝塞尔而不是直线：树里同一层到下一层经常有纵向偏移，直线会从卡片中间
 * 穿过，看起来像两条线交叉；贝塞尔从两侧水平进出，一眼能看出谁连谁。
 *
 * 加载方式：入口 `client.js` 通过 `require.async('./client.graph.geometry.js')` 取得本块。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-split-workspaces/client.graph.geometry.js',
  factory() {
/**
 * 一条边的几何：起点在源卡片右边缘中点，终点在目标卡片左边缘偏里一点。
 *
 * 用三次贝塞尔而不是直线：树里同一层到下一层经常有纵向偏移，直线会从卡片
 * 中间穿过，看起来像两条线交叉；贝塞尔从两侧水平进出，一眼能看出谁连谁。
 *
 * @param from - 源卡片矩形 `{ x, y, w, h }`。
 * @param to - 目标卡片矩形。
 * @returns `{ d, mx, my, ax, ay }` —— 路径、中点（放删除按钮）、箭头尖。
 */
function edgeGeometry(from, to) {
  const x1 = from.x + from.w;
  const y1 = from.y + from.h / 2;
  const ax = to.x - 7;
  const ay = to.y + to.h / 2;
  const dx = Math.max(38, Math.abs(ax - x1) * 0.45);
  const c1x = x1 + dx;
  const c1y = y1;
  const c2x = ax - dx;
  const c2y = ay;
  const d = 'M ' + x1 + ' ' + y1 + ' C ' + c1x + ' ' + c1y + ', ' + c2x + ' ' + c2y + ', ' + ax + ' ' + ay;
  // 三次贝塞尔在 t=0.5 处的点：(P0 + 3P1 + 3P2 + P3) / 8。
  const mx = (x1 + 3 * c1x + 3 * c2x + ax) / 8;
  const my = (y1 + 3 * c1y + 3 * c2y + ay) / 8;
  return { d, mx, my, ax, ay };
}

    return { edgeGeometry };
  },
});
