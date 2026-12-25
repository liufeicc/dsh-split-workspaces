/**
 * 平铺面板的顶部栏：模式切换、保存、添加工作区、错误行。
 *
 * 从 `client.view.js` 拆出来的理由：顶部栏只依赖「当前模式 / 保存状态 / 工作区
 * 候选」这几个值，与棋盘布局、派单图、浮窗没有关系。把它做成一个纯展示组件后，
 * 视图块只剩一句 `h(PanelHeader, ...)`，改按钮不用翻过整块渲染代码。
 *
 * 所有动作都由调用方传入：组件不读 store，也不自己发远端请求。
 *
 * 加载方式：入口 `client.js` 通过 `require.async('./client.view.header.js')` 取得本块，
 * 再作为 `header` 注入给视图块。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-split-workspaces/client.view.header.js',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    /**
     * @param deps.css / deps.cx - class 名与拼接工具。
     * @param deps.menu - 菜单零件（`Popover` / `MenuItem`）。
     * @returns `{ PanelHeader }`。
     */
    function createPanelHeader({ css, cx, menu }) {
      const { Popover, MenuItem } = menu;

      /**
       * @param props.t - 翻译函数。
       * @param props.modeState - `{ mode }` 快照。
       * @param props.viewModeStore - 模式 store（`setMode`）。
       * @param props.graphModel - 图纯模型（`MODE_TILES` / `MODE_GRAPH`）。
       * @param props.saveState - `'idle' | 'saving' | 'saved'`。
       * @param props.canSaveLayout - 保存按钮是否可用。
       * @param props.onSave - 保存动作。
       * @param props.addBusy - 添加菜单是否在忙。
       * @param props.addable - 还没铺开的工作区。
       * @param props.items - 全部工作区。
       * @param props.onPickWorkspace - 打开文件夹选择器。
       * @param props.runAdd - 统一处理忙碌与报错。
       * @param props.onAdoptWorkspace - 把一个工作区铺到棋盘。
       * @returns 顶部栏元素。
       */
      function renderPanelHeader(props) {
        const {
          t, modeState, viewModeStore, graphModel, saveState, canSaveLayout, onSave,
          addBusy, addable, items, onPickWorkspace, runAdd, onAdoptWorkspace,
          accelerateEnabled, accelerateBusy, onToggleAccelerate, memoryInfo,
        } = props;

        /* 内存徽标：显示 Host 进程占用 / 整机内存的百分比，悬停看 GB 明细。 */
        const memoryPercent = memoryInfo !== null && memoryInfo !== undefined
          && Number.isFinite(memoryInfo.percent) ? memoryInfo.percent : null;
        const formatBytes = (bytes) => {
          if (typeof bytes !== 'number' || !Number.isFinite(bytes)) return '—';
          if (bytes >= 1024 * 1024 * 1024) return (bytes / (1024 * 1024 * 1024)).toFixed(1) + ' GB';
          return Math.round(bytes / (1024 * 1024)) + ' MB';
        };
        const memoryPercentText = memoryPercent === null
          ? ''
          : (memoryPercent >= 10 ? String(Math.round(memoryPercent)) : memoryPercent.toFixed(1));
        const memoryBadge = memoryPercent === null ? null : h('span', {
          key: 'memory',
          className: css.memoryUsage,
          title: t('panel.memoryUsageHint', {
            rss: formatBytes(memoryInfo.rss),
            total: formatBytes(memoryInfo.total),
            percent: memoryPercentText,
          }),
        }, t('panel.memoryUsage', {
          percent: memoryPercentText,
          mb: String(Math.round((Number.isFinite(memoryInfo.rss) ? memoryInfo.rss : 0) / (1024 * 1024))),
        }));

        /*
         * 自动加速开关：放在「平铺模式 / 任务分派」左侧，默认打开。
         * 真正的回收逻辑在 Host 的自动加速控制器里；这里只负责显示状态与切换设置。
         */
        const accelerateToggle = h('button', {
          key: 'accelerate',
          type: 'button',
          className: css.accelerateSwitch,
          role: 'switch',
          'aria-checked': accelerateEnabled === true,
          'aria-label': t('panel.autoAccelerate'),
          title: t('panel.autoAccelerateHint'),
          disabled: accelerateBusy === true,
          'data-action': 'toggle-accelerate',
          onClick: () => { if (typeof onToggleAccelerate === 'function') onToggleAccelerate(); },
        },
          h('span', { className: css.accelerateLabel }, t('panel.autoAccelerate')),
          h('span', {
            className: cx(css.accelerateTrack, accelerateEnabled === true ? css.accelerateTrackOn : null),
            'aria-hidden': true,
          }, h('span', { className: css.accelerateThumb })));

        const modeSwitch = h('div', { className: css.modes, role: 'group', 'aria-label': t('mode.tilesHint') },
          h('button', {
            key: 'graph',
            type: 'button',
            className: css.mode,
            'aria-pressed': modeState.mode === graphModel.MODE_GRAPH,
            title: t('mode.graphHint'),
            onClick: () => viewModeStore.setMode(graphModel.MODE_GRAPH),
          }, t('mode.graph')),
          h('button', {
            key: 'tiles',
            type: 'button',
            className: css.mode,
            'aria-pressed': modeState.mode === graphModel.MODE_TILES,
            title: t('mode.tilesHint'),
            onClick: () => viewModeStore.setMode(graphModel.MODE_TILES),
          }, t('mode.tiles')));

        return h('header', { className: css.head },
          h('div', { className: css.headMain },
            h('h1', { className: css.title }, t('panel.title'))),
          h('div', { className: css.headActions },
            memoryBadge,
            accelerateToggle,
            modeSwitch,
            h('button', {
              type: 'button',
              className: cx(css.iconButton, css.saveLayout),
              title: t('panel.saveHint'),
              'aria-label': saveState === 'saved'
                ? t('panel.saved')
                : saveState === 'saving' ? t('panel.saving') : t('panel.save'),
              'data-state': saveState,
              'data-action': 'save-layout',
              disabled: !canSaveLayout || saveState === 'saving',
              onClick: () => { void onSave(); },
            }, saveState === 'saved'
              ? h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
                h('path', {
                  d: 'M3.2 8.3l3.1 3.1 6.5-7',
                  stroke: 'currentColor',
                  strokeWidth: 1.5,
                  strokeLinecap: 'round',
                  strokeLinejoin: 'round',
                }))
              : saveState === 'saving'
                ? h('svg', {
                  className: css.saveSpinner,
                  width: 14,
                  height: 14,
                  viewBox: '0 0 16 16',
                  fill: 'none',
                  'aria-hidden': true,
                }, h('circle', {
                  cx: 8,
                  cy: 8,
                  r: 5.2,
                  stroke: 'currentColor',
                  strokeWidth: 1.5,
                  strokeLinecap: 'round',
                  strokeDasharray: '20 12',
                }))
                : h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
                  h('path', {
                    d: 'M3.5 2.5h7.2l1.8 1.8v9.2h-9v-11z',
                    stroke: 'currentColor',
                    strokeWidth: 1.3,
                    strokeLinejoin: 'round',
                  }),
                  h('path', {
                    d: 'M5.8 2.5v3.2h4.4V2.5M5.8 13.5V9.8h4.4v3.7',
                    stroke: 'currentColor',
                    strokeWidth: 1.3,
                    strokeLinejoin: 'round',
                  }))),
            h(Popover, {
              label: addBusy ? t('panel.adding') : t('panel.add'),
              title: t('panel.add'),
              align: 'end',
              disabled: addBusy,
            }, (close) => [
              h(MenuItem, {
                key: 'new',
                label: t('panel.newWorkspace'),
                hint: t('panel.newWorkspaceHint'),
                onClick: () => {
                  close();
                  onPickWorkspace();
                },
              }),
              ...(items.length === 0
                ? [h('div', { key: 'none', className: css.menuNote }, t('panel.noWorkspace'))]
                : addable.length === 0
                  ? [h('div', { key: 'all', className: css.menuNote }, t('panel.addAllOpen'))]
                  : addable.map((item) => h(MenuItem, {
                      key: item.workspaceId,
                      label: item.title,
                      hint: item.path,
                      onClick: () => {
                        close();
                        runAdd(() => onAdoptWorkspace(item.workspaceId));
                      },
                    }))),
            ])));
      }

      return { renderPanelHeader };
    }

    return { createPanelHeader };
  },
});
